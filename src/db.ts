import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { restrictToOwner } from './permissions.js';
import { embedSource } from './embed-source.js';
import { encodeVector, decodeVector, vectorNorm, cosine, type VectorHit } from './vectors.js';
import { toFtsQueries } from './fts-query.js';
import type { MemoryRow, MemoryCategory, EvictionConfig, NewMemory, Embedded, StoreResult } from './types.js';
import { EVICTION_EXEMPT_CATEGORIES } from './types.js';
import type { CheckpointResult, DbHealth, FileStat } from './db-health.js';

export const DEFAULT_DATA_DIR = path.join(os.homedir(), '.claude-memory');

/**
 * A new memory whose top match scores above this is a duplicate. Only memories of the same project
 * count, so a project-scoped query never loses a fact to another project's copy; a durable memory
 * ignores ephemerals, which are cleared at session end.
 */
export const DEDUP_THRESHOLD = 0.85;

const SCHEMA_VERSION = 3;
const BUSY_TIMEOUT_MS = 5000;

/**
 * Switching a rollback-journal file to WAL needs an exclusive lock, and when several
 * processes race for it SQLite returns BUSY without waiting for the busy timeout.
 * That happens when sessions start together on a new or pre-WAL database.
 */
function enableWal(db: BetterSqlite3.Database): void {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      db.pragma('journal_mode = WAL');
      return;
    } catch (err) {
      if ((err as { code?: string }).code !== 'SQLITE_BUSY' || Date.now() > deadline) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

/**
 * Keyword index. It keeps its own copy of the text: memories has a TEXT key, and VACUUM may
 * renumber the rowids an external-content table would point at. memory_fts_keys gives each
 * memory a stable integer key for the FTS rowid, so a delete is a lookup, not a scan.
 * Triggers keep it in sync, so server versions that predate it keep it current too; they are
 * dropped and recreated (never IF NOT EXISTS) so a later schema version can change them.
 */
function createKeywordIndex(db: BetterSqlite3.Database): void {
  db.exec(`
    DROP TRIGGER IF EXISTS memories_fts_ai;
    DROP TRIGGER IF EXISTS memories_fts_au;
    DROP TRIGGER IF EXISTS memories_fts_ad;
    DROP TABLE IF EXISTS memories_fts;
    DROP TABLE IF EXISTS memory_fts_keys;
    CREATE TABLE memory_fts_keys (key INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE);
    -- remove_diacritics folds NFC, NFD and unaccented spellings together (macOS paths are NFD)
    CREATE VIRTUAL TABLE memories_fts USING fts5(text, tags, tokenize = 'trigram remove_diacritics 1');
    CREATE TRIGGER memories_fts_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memory_fts_keys (id) VALUES (NEW.id);
      INSERT INTO memories_fts (rowid, text, tags)
        VALUES ((SELECT key FROM memory_fts_keys WHERE id = NEW.id), NEW.text, NEW.tags);
    END;
    CREATE TRIGGER memories_fts_au AFTER UPDATE OF text, tags ON memories
      WHEN NEW.text IS NOT OLD.text OR NEW.tags IS NOT OLD.tags BEGIN
      UPDATE memories_fts SET text = NEW.text, tags = NEW.tags
        WHERE rowid = (SELECT key FROM memory_fts_keys WHERE id = OLD.id);
    END;
    CREATE TRIGGER memories_fts_ad AFTER DELETE ON memories BEGIN
      DELETE FROM memories_fts WHERE rowid = (SELECT key FROM memory_fts_keys WHERE id = OLD.id);
      DELETE FROM memory_fts_keys WHERE id = OLD.id;
    END;
    INSERT INTO memory_fts_keys (id) SELECT id FROM memories;
    INSERT INTO memories_fts (rowid, text, tags) SELECT k.key, m.text, m.tags FROM memories m JOIN memory_fts_keys k USING(id);
  `);
}

/**
 * False when a keyword index object is missing, or the index and memories disagree on row
 * counts: writes made past the triggers, or a REPLACE (which fires no delete trigger) leaving
 * an orphaned index row.
 */
function keywordIndexIntact(db: BetterSqlite3.Database): boolean {
  if (!hasObjects(db, ['memories_fts', 'memory_fts_keys', 'memories_fts_ai', 'memories_fts_au', 'memories_fts_ad'])) return false;
  const rows = countRows(db, 'memories');
  return countRows(db, 'memory_fts_keys') === rows && countRows(db, 'memories_fts') === rows;
}

function hasObjects(db: BetterSqlite3.Database, names: string[]): boolean {
  const found = db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN (${names.map(() => '?').join(',')})`).get(...names) as { n: number };
  return found.n === names.length;
}

/**
 * Stamps updated_at when a memory's content changes, in SQL so edits by any server version
 * count. Its own UPDATE doesn't re-fire it: updated_at isn't in the OF list.
 */
function createEditStamp(db: BetterSqlite3.Database): void {
  db.exec(`
    DROP TRIGGER IF EXISTS memories_au_stamp;
    CREATE TRIGGER memories_au_stamp AFTER UPDATE OF text, tags, category, file_path ON memories
      WHEN NEW.text IS NOT OLD.text OR NEW.tags IS NOT OLD.tags
        OR NEW.category IS NOT OLD.category OR NEW.file_path IS NOT OLD.file_path BEGIN
      UPDATE memories SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
    END;
  `);
}

/**
 * Copies the database as it is before an open upgrades its schema; restoring the copy is the
 * rollback. Runs inside the upgrade's write lock, so no other process can upgrade first, and
 * reads through SQLite, so rows still only in the WAL are included, which a file copy misses.
 * Written under a temporary name and renamed, so a crash never leaves a truncated backup in
 * place. An older backup is replaced: one left by a failed upgrade, or from before a restore,
 * would miss everything written since.
 */
function backUpBeforeUpgrade(db: BetterSqlite3.Database, dbPath: string, from: number): string {
  const backup = `${dbPath}.pre-schema-${SCHEMA_VERSION}`;
  const partial = `${backup}.partial`;
  try {
    // A leftover from a crash, or a planted symlink: never write through it or inherit its mode
    fs.rmSync(partial, { force: true });
    const fd = fs.openSync(partial, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, db.serialize());
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(partial, backup);
    // Otherwise a power cut can keep the upgrade's commit but lose the rename
    const dirFd = fs.openSync(path.dirname(backup), 'r');
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch (err) {
    // A disk-full write would otherwise keep holding the space needed to retry
    try { fs.unlinkSync(partial); } catch { /* nothing written */ }
    throw new Error(`could not back up ${dbPath} to ${backup}, so it was not upgraded from schema ${from} to ${SCHEMA_VERSION}: ${(err as Error).message}`);
  }
  return backup;
}

function countRows(db: BetterSqlite3.Database, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

export interface RepoRelationship {
  id: number;
  source_project: string;
  target_project: string;
  relationship_type: string;
  description: string;
  file_path: string | null;
  created_at: string;
}

export interface MemoryUpdateFields {
  text?: string;
  category?: MemoryCategory;
  file_path?: string | null;
  tags?: string | null;
  pinned?: boolean;
  load_with?: string | null;
  ephemeral?: boolean;
}

export interface UnsearchableRow {
  id: string;
  text: string;
  tags: string | null;
}

export interface UpgradeBackup {
  path: string;
  from: number;
  to: number;
}

export interface MemoryDb {
  /** The backup this open made before upgrading the schema; null if it upgraded nothing. */
  readonly upgradeBackup: UpgradeBackup | null;
  insertMemory(id: string, text: string, category: MemoryCategory, file_path?: string | null, git_sha?: string | null, project?: string | null, pinned?: boolean, tags?: string | null, load_with?: string | null, ephemeral?: boolean): void;
  updateMemory(id: string, fields: MemoryUpdateFields): void;
  pinMemory(id: string): void;
  unpinMemory(id: string): void;
  deleteMemory(id: string): void;
  /** Dedup, insert the row and its vector, then evict, as one transaction. */
  storeMemory(memory: NewMemory, embedded: Embedded, eviction: EvictionConfig): StoreResult;
  /** Update the row; write the vector only if it still matches the row's text and tags afterwards. Returns whether it did. */
  updateMemoryAndVector(id: string, fields: MemoryUpdateFields, embedded: Embedded): boolean;
  /** Write the vector only if it was embedded from the row's current text and tags. False if the row changed or is gone. */
  putVectorIfCurrent(id: string, embedded: Embedded): boolean;
  searchVectors(queryVector: ArrayLike<number>, k: number, project?: string): VectorHit[];
  /** Cosine scores for these ids, leaving out any whose vector is missing or outdated. */
  scoreVectors(queryVector: ArrayLike<number>, ids: readonly string[]): Map<string, number>;
  /** Ids of memories containing every word of the text (3+ characters, as substrings), else any identifier in it; best first. */
  searchKeywords(text: string, k: number, project?: string): string[];
  /** Rows search can't find as they read now: no vector, or one embedded from other text or tags. */
  listUnsearchable(project?: string): UnsearchableRow[];
  /** The row as it reads now if it is still unsearchable, otherwise undefined. */
  getUnsearchable(id: string): UnsearchableRow | undefined;
  getMemory(id: string): MemoryRow | undefined;
  listMemories(category?: MemoryCategory, project?: string): MemoryRow[];
  listEphemeralMemories(project: string): MemoryRow[];
  clearEphemeralMemories(project: string): string[];
  updateLastAccessed(ids: string[]): void;
  countMemories(): number;
  getEvictableIds(config: EvictionConfig): string[];
  addRelationship(source: string, target: string, type: string, description: string, file_path?: string | null): number;
  removeRelationship(id: number): void;
  getRepoMap(project?: string): RepoRelationship[];
  /**
   * Copies committed WAL frames into the main file without waiting on any other connection. SQLite
   * only does this by itself once the WAL reaches 1000 pages, or when the last connection closes,
   * which never happens while any other session is open.
   */
  checkpoint(): CheckpointResult;
  /** Checkpoints, then reads the counts from one snapshot; integrity adds SQLite's full integrity check. */
  health(options?: { integrity?: boolean }): DbHealth;
  close(): void;
}

export function createMemoryDb(dbPath: string): MemoryDb {
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  // One server process runs per Claude session, all on this file; writers wait up to 5s for each other
  const db: BetterSqlite3.Database = new Database(dbPath, { timeout: BUSY_TIMEOUT_MS });
  enableWal(db);
  // SQLite gives new -wal/-shm files the db file's mode, but existing ones keep theirs; backups hold every memory too
  const backups = fs.readdirSync(dir).filter(f => f.startsWith(`${path.basename(dbPath)}.pre-schema-`)).map(f => path.join(dir, f));
  restrictToOwner(dir, [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, ...backups]);

  let upgradeBackup: UpgradeBackup | null = null;
  db.transaction(() => {
    const version = db.pragma('user_version', { simple: true }) as number;
    // Before any DDL below, so the backup is the file as the older version left it. A new file has nothing to keep.
    if (version < SCHEMA_VERSION && hasObjects(db, ['memories'])) {
      upgradeBackup = { path: backUpBeforeUpgrade(db, dbPath, version), from: version, to: SCHEMA_VERSION };
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        category TEXT NOT NULL,
        file_path TEXT,
        git_sha TEXT,
        project TEXT,
        created_at TEXT NOT NULL,
        last_accessed TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        tags TEXT,
        load_with TEXT,
        ephemeral INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_memories_category ON memories(category);
      CREATE INDEX IF NOT EXISTS idx_memories_project ON memories(project);
      CREATE INDEX IF NOT EXISTS idx_memories_file_path ON memories(file_path);

      CREATE TABLE IF NOT EXISTS repo_relationships (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_project TEXT NOT NULL,
        target_project TEXT NOT NULL,
        relationship_type TEXT NOT NULL,
        description TEXT NOT NULL,
        file_path TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_rel_source ON repo_relationships(source_project);
      CREATE INDEX IF NOT EXISTS idx_rel_target ON repo_relationships(target_project);
    `);

    // Column migrations for DBs made by older versions; checked inside the lock so two processes can't both add one
    const columns = db.prepare('PRAGMA table_info(memories)').all() as { name: string }[];
    if (!columns.some(c => c.name === 'last_accessed')) {
      db.exec('ALTER TABLE memories ADD COLUMN last_accessed TEXT');
    }
    if (!columns.some(c => c.name === 'pinned')) {
      db.exec('ALTER TABLE memories ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
    }
    if (!columns.some(c => c.name === 'tags')) {
      db.exec('ALTER TABLE memories ADD COLUMN tags TEXT');
    }
    if (!columns.some(c => c.name === 'load_with')) {
      db.exec('ALTER TABLE memories ADD COLUMN load_with TEXT');
    }
    if (!columns.some(c => c.name === 'ephemeral')) {
      db.exec('ALTER TABLE memories ADD COLUMN ephemeral INTEGER NOT NULL DEFAULT 0');
    }
    if (!columns.some(c => c.name === 'updated_at')) {
      db.exec('ALTER TABLE memories ADD COLUMN updated_at TEXT');
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_memories_ephemeral ON memories(ephemeral);

      -- A separate table, not a column: memory_list is SELECT * over memories
      CREATE TABLE IF NOT EXISTS memory_vectors (
        id TEXT PRIMARY KEY,
        dim INTEGER NOT NULL,
        source TEXT NOT NULL,
        vector BLOB NOT NULL
      );
      -- In SQL rather than code so deletes by any server version drop the vector too
      CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories
        BEGIN DELETE FROM memory_vectors WHERE id = OLD.id; END;
    `);
    // Rebuilt, triggers included, whenever it is incomplete: a lost trigger would otherwise drift forever.
    // Never on a newer schema, which may have changed these objects on purpose.
    const repair = version <= SCHEMA_VERSION;
    if (version < 2 || (repair && !keywordIndexIntact(db))) createKeywordIndex(db);
    if (version < 3 || (repair && !hasObjects(db, ['memories_au_stamp']))) createEditStamp(db);
    if (version < SCHEMA_VERSION) {
      db.pragma(`user_version = ${SCHEMA_VERSION}`);
    }
  }).immediate();

  const exemptList = [...EVICTION_EXEMPT_CATEGORIES].map(() => '?').join(',');
  const evictableSql = `
    SELECT id FROM memories
    WHERE id IS NOT ? AND pinned = 0 AND ephemeral = 0 AND category NOT IN (${exemptList})
    ORDER BY COALESCE(last_accessed, created_at) ASC
    LIMIT ?`;
  const countStmt = db.prepare('SELECT COUNT(*) as count FROM memories');
  const evictStmt = db.prepare(`DELETE FROM memories WHERE id IN (${evictableSql})`);
  const getStmt = db.prepare('SELECT * FROM memories WHERE id = ?');
  // Not OR REPLACE: a replace fires no delete triggers and would orphan the old keyword index row
  const insertStmt = db.prepare(`
    INSERT INTO memories (id, text, category, file_path, git_sha, project, created_at, last_accessed, pinned, tags, load_with, ephemeral)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
  `);
  const putVectorStmt = db.prepare('INSERT OR REPLACE INTO memory_vectors (id, dim, source, vector) VALUES (?, ?, ?, ?)');
  // The inner join skips vectors whose row is gone
  const vectorsStmt = db.prepare('SELECT v.id, v.vector FROM memory_vectors v JOIN memories m USING(id) WHERE v.dim = ?');
  const projectVectorsStmt = db.prepare('SELECT v.id, v.vector FROM memory_vectors v JOIN memories m USING(id) WHERE v.dim = ? AND m.project = ?');
  const sourcesSql = 'SELECT m.id, m.text, m.tags, v.source FROM memories m LEFT JOIN memory_vectors v USING(id)';
  const sourcesStmt = db.prepare(sourcesSql);
  const projectSourcesStmt = db.prepare(`${sourcesSql} WHERE m.project = ?`);
  const sourceStmt = db.prepare(`${sourcesSql} WHERE m.id = ?`);
  // Bound as (project, durable): the scope storeTx dedups a new memory within
  const dedupScope = 'm.project IS ? AND NOT (? AND m.ephemeral = 1)';
  const dedupVectorsStmt = db.prepare(`SELECT v.id, v.vector FROM memory_vectors v JOIN memories m USING(id) WHERE v.dim = ? AND ${dedupScope}`);
  const keywordSql = 'SELECT k.id FROM memories_fts f JOIN memory_fts_keys k ON k.key = f.rowid JOIN memories m ON m.id = k.id WHERE memories_fts MATCH ?';
  const keywordStmt = db.prepare(`${keywordSql} ORDER BY bm25(memories_fts) LIMIT ?`);
  const projectKeywordStmt = db.prepare(`${keywordSql} AND m.project = ? ORDER BY bm25(memories_fts) LIMIT ?`);
  const vectorStmt = db.prepare('SELECT vector FROM memory_vectors WHERE id = ? AND dim = ?');
  const sameTextStmt = db.prepare(`${sourcesSql} WHERE m.text = ? AND ${dedupScope}`);
  type SourceRow = UnsearchableRow & { source: string | null };
  // Compared in JS so embedSource stays the only definition of what gets embedded
  const unsearchable = (r: SourceRow) => r.source !== embedSource(r.text, r.tags);
  const withoutSource = ({ id, text, tags }: SourceRow): UnsearchableRow => ({ id, text, tags });

  function insertRow(id: string, text: string, category: MemoryCategory, file_path?: string | null, git_sha?: string | null, project?: string | null, pinned = false, tags: string | null = null, load_with: string | null = null, ephemeral = false): void {
    insertStmt.run(id, text, category, file_path ?? null, git_sha ?? null, project ?? null, new Date().toISOString(), pinned ? 1 : 0, tags ?? null, load_with ?? null, ephemeral ? 1 : 0);
  }

  function putVector(id: string, { vector, source }: Embedded): void {
    putVectorStmt.run(id, vector.length, source, encodeVector(vector));
  }

  function updateRow(id: string, fields: MemoryUpdateFields): void {
    const setParts: string[] = [];
    const params: unknown[] = [];

    if (fields.text !== undefined) { setParts.push('text = ?'); params.push(fields.text); }
    if (fields.category !== undefined) { setParts.push('category = ?'); params.push(fields.category); }
    if ('file_path' in fields) { setParts.push('file_path = ?'); params.push(fields.file_path ?? null); }
    if ('tags' in fields) { setParts.push('tags = ?'); params.push(fields.tags ?? null); }
    if (fields.pinned !== undefined) { setParts.push('pinned = ?'); params.push(fields.pinned ? 1 : 0); }
    if ('load_with' in fields) { setParts.push('load_with = ?'); params.push(fields.load_with ?? null); }
    if (fields.ephemeral !== undefined) { setParts.push('ephemeral = ?'); params.push(fields.ephemeral ? 1 : 0); }

    if (setParts.length === 0) return;
    params.push(id);
    db.prepare(`UPDATE memories SET ${setParts.join(', ')} WHERE id = ?`).run(...params);
  }

  function rank(queryVector: ArrayLike<number>, rows: Array<{ id: string; vector: Buffer }>, k: number): VectorHit[] {
    const queryNorm = vectorNorm(queryVector);
    const hits = rows
      .map(row => ({ id: row.id, score: cosine(queryVector, queryNorm, decodeVector(row.vector)) }))
      .sort((a, b) => b.score - a.score);
    // A vector embedded from text the memory no longer has (edited by an older server, or
    // by another session mid-embed) would match the old wording; skip it until it is healed
    const current: VectorHit[] = [];
    for (const hit of hits) {
      // Outside a transaction another session can delete a hit after the scan; skip it
      const row = sourceStmt.get(hit.id) as SourceRow | undefined;
      if (row && !unsearchable(row)) current.push(hit);
      if (current.length === k) break;
    }
    return current;
  }

  function search(queryVector: ArrayLike<number>, k: number, project?: string): VectorHit[] {
    if (k <= 0) return [];
    const rows = (project
      ? projectVectorsStmt.all(queryVector.length, project)
      : vectorsStmt.all(queryVector.length)) as Array<{ id: string; vector: Buffer }>;
    return rank(queryVector, rows, k);
  }

  /** Evict down to the limit, never the memory just stored (`keep`). */
  function evict(config: EvictionConfig, keep: string): number {
    const excess = (countStmt.get() as { count: number }).count - config.maxMemories;
    if (excess <= 0) return 0;
    return evictStmt.run([keep, ...EVICTION_EXEMPT_CATEGORIES, excess]).changes;
  }

  const storeTx = db.transaction((memory: NewMemory, embedded: Embedded, eviction: EvictionConfig): StoreResult => {
    const scope = [memory.project ?? null, memory.ephemeral ? 0 : 1];
    const [top] = rank(embedded.vector, dedupVectorsStmt.all(embedded.vector.length, ...scope) as Array<{ id: string; vector: Buffer }>, 1);
    if (top && top.score > DEDUP_THRESHOLD) {
      return { stored: false, id: top.id, existing: (getStmt.get(top.id) as MemoryRow).text };
    }
    // Memories with no current vector are invisible to the check above; an identical text still counts
    const twin = (sameTextStmt.all(memory.text, ...scope) as SourceRow[]).find(unsearchable);
    if (twin) return { stored: false, id: twin.id, existing: twin.text };
    const id = randomUUID();
    insertRow(id, memory.text, memory.category, memory.file_path, memory.git_sha, memory.project, memory.pinned, memory.tags, memory.load_with, memory.ephemeral);
    putVector(id, embedded);
    return { stored: true, id, evicted: evict(eviction, id) };
  });

  function putIfCurrent(id: string, embedded: Embedded): boolean {
    const row = getStmt.get(id) as MemoryRow | undefined;
    // Another session may have changed the text or tags since this vector was embedded
    if (!row || embedSource(row.text, row.tags) !== embedded.source) return false;
    putVector(id, embedded);
    return true;
  }

  const putIfCurrentTx = db.transaction(putIfCurrent);

  const updateTx = db.transaction((id: string, fields: MemoryUpdateFields, embedded: Embedded): boolean => {
    updateRow(id, fields);
    return putIfCurrent(id, embedded);
  });

  function checkpoint(): CheckpointResult {
    const [result] = db.pragma('wal_checkpoint(PASSIVE)') as { busy: number; log: number; checkpointed: number }[];
    return { busy: result.busy !== 0, walFrames: result.log, checkpointedFrames: result.checkpointed };
  }

  return {
    upgradeBackup,

    insertMemory: insertRow,

    updateMemory: updateRow,

    pinMemory(id) {
      db.prepare('UPDATE memories SET pinned = 1 WHERE id = ?').run(id);
    },

    unpinMemory(id) {
      db.prepare('UPDATE memories SET pinned = 0 WHERE id = ?').run(id);
    },

    deleteMemory(id) {
      db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    },

    storeMemory(memory, embedded, eviction) {
      return storeTx.immediate(memory, embedded, eviction);
    },

    updateMemoryAndVector(id, fields, embedded) {
      return updateTx.immediate(id, fields, embedded);
    },

    putVectorIfCurrent(id, embedded) {
      return putIfCurrentTx.immediate(id, embedded);
    },

    searchVectors(queryVector, k, project?) {
      return search(queryVector, k, project);
    },

    scoreVectors(queryVector, ids) {
      const queryNorm = vectorNorm(queryVector);
      const scores = new Map<string, number>();
      for (const id of ids) {
        const vec = vectorStmt.get(id, queryVector.length) as { vector: Buffer } | undefined;
        const row = sourceStmt.get(id) as SourceRow | undefined;
        if (vec && row && !unsearchable(row)) scores.set(id, cosine(queryVector, queryNorm, decodeVector(vec.vector)));
      }
      return scores;
    },

    searchKeywords(text, k, project?) {
      if (k <= 0) return [];
      for (const match of toFtsQueries(text)) {
        const rows = (project ? projectKeywordStmt.all(match, project, k) : keywordStmt.all(match, k)) as { id: string }[];
        if (rows.length > 0) return rows.map(r => r.id);
      }
      return [];
    },

    listUnsearchable(project?) {
      const rows = (project ? projectSourcesStmt.all(project) : sourcesStmt.all()) as SourceRow[];
      return rows.filter(unsearchable).map(withoutSource);
    },

    getUnsearchable(id) {
      const row = sourceStmt.get(id) as SourceRow | undefined;
      return row && unsearchable(row) ? withoutSource(row) : undefined;
    },

    getMemory(id) {
      return getStmt.get(id) as MemoryRow | undefined;
    },

    listMemories(category?, project?) {
      let sql = 'SELECT * FROM memories WHERE 1=1';
      const params: string[] = [];

      if (category) {
        sql += ' AND category = ?';
        params.push(category);
      }
      if (project) {
        sql += ' AND project = ?';
        params.push(project);
      }

      sql += ' ORDER BY created_at DESC';
      return db.prepare(sql).all(...params) as MemoryRow[];
    },

    updateLastAccessed(ids) {
      if (ids.length === 0) return;
      const now = new Date().toISOString();
      const stmt = db.prepare('UPDATE memories SET last_accessed = ? WHERE id = ?');
      const tx = db.transaction(() => {
        for (const id of ids) {
          stmt.run(now, id);
        }
      });
      tx();
    },

    countMemories() {
      return (countStmt.get() as { count: number }).count;
    },

    getEvictableIds(config) {
      const excess = this.countMemories() - config.maxMemories;
      if (excess <= 0) return [];
      return (db.prepare(evictableSql).all([null, ...EVICTION_EXEMPT_CATEGORIES, excess]) as { id: string }[]).map(r => r.id);
    },

    listEphemeralMemories(project) {
      return db.prepare(
        'SELECT * FROM memories WHERE ephemeral = 1 AND project = ? ORDER BY created_at DESC'
      ).all(project) as MemoryRow[];
    },

    clearEphemeralMemories(project) {
      const rows = db.prepare(
        'DELETE FROM memories WHERE ephemeral = 1 AND project = ? RETURNING id'
      ).all(project) as { id: string }[];
      return rows.map(r => r.id);
    },

    addRelationship(source, target, type, description, file_path) {
      const result = db.prepare(`
        INSERT INTO repo_relationships (source_project, target_project, relationship_type, description, file_path, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(source, target, type, description, file_path ?? null, new Date().toISOString());
      return Number(result.lastInsertRowid);
    },

    removeRelationship(id) {
      db.prepare('DELETE FROM repo_relationships WHERE id = ?').run(id);
    },

    getRepoMap(project?) {
      if (project) {
        return db.prepare(
          'SELECT * FROM repo_relationships WHERE source_project = ? OR target_project = ? ORDER BY created_at DESC'
        ).all(project, project) as RepoRelationship[];
      }
      return db.prepare('SELECT * FROM repo_relationships ORDER BY created_at DESC').all() as RepoRelationship[];
    },

    checkpoint() {
      return checkpoint();
    },

    health({ integrity = false } = {}) {
      // Before the read transaction below: inside it, the checkpoint could copy no further than that transaction's own snapshot
      const checkpointResult = checkpoint();
      const counts = db.transaction(() => ({
        schemaVersion: db.pragma('user_version', { simple: true }) as number,
        memories: countRows(db, 'memories'),
        vectors: countRows(db, 'memory_vectors'),
        orphanVectors: (db.prepare('SELECT COUNT(*) AS n FROM memory_vectors v WHERE NOT EXISTS (SELECT 1 FROM memories m WHERE m.id = v.id)').get() as { n: number }).n,
        keywordKeys: countRows(db, 'memory_fts_keys'),
        keywordRows: countRows(db, 'memories_fts'),
        unsearchable: (sourcesStmt.all() as SourceRow[]).filter(unsearchable).length,
        ...(integrity ? { integrity: (db.pragma('integrity_check') as { integrity_check: string }[]).map(r => r.integrity_check) } : {}),
      }))();
      return {
        ...counts,
        expectedSchemaVersion: SCHEMA_VERSION,
        checkpoint: checkpointResult,
        files: { database: fileStat(dbPath), wal: fileStat(`${dbPath}-wal`) },
      };
    },

    close() {
      db.close();
    },
  };
}

/** Size and modification time, or null when the file doesn't exist (no -wal between sessions). Other errors are thrown. */
export function fileStat(file: string): FileStat | null {
  try {
    const stat = fs.statSync(file);
    return { bytes: stat.size, modified: stat.mtime.toISOString() };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

// Default singleton for production
let _default: MemoryDb | null = null;

// Singleton branch untestable without polluting production code with a reset hook
/* v8 ignore next 5 */
export function getDefaultDb(): MemoryDb {
  if (!_default) {
    _default = createMemoryDb(path.join(DEFAULT_DATA_DIR, 'memory.db'));
  }
  return _default;
}
