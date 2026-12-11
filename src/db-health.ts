/** What a PASSIVE checkpoint did: SQLite's own (busy, log, checkpointed) result. */
export interface CheckpointResult {
  /** Another connection held a lock the checkpoint needed, so it did nothing. */
  busy: boolean;
  /** Frames in the WAL; -1 when the database isn't in WAL mode. */
  walFrames: number;
  /**
   * Of those, frames now copied into the main file. Fewer means a session mid-read still needs the rest:
   * routine with several sessions open, and copied by a later checkpoint once that read ends.
   */
  checkpointedFrames: number;
}

export interface FileStat {
  bytes: number;
  modified: string;
}

/** Facts about the database, the counts read from one snapshot so concurrent writers can't skew them. */
export interface DbHealth {
  schemaVersion: number;
  expectedSchemaVersion: number;
  memories: number;
  vectors: number;
  /** Vectors whose memory is gone. */
  orphanVectors: number;
  keywordKeys: number;
  keywordRows: number;
  unsearchable: number;
  checkpoint: CheckpointResult;
  /**
   * For information only: the WAL file keeps its largest size after a checkpoint, and the main file
   * is only written when there is something to copy, so neither says whether anything is waiting.
   */
  files: { database: FileStat | null; wal: FileStat | null };
  /** SQLite's integrity_check output, ["ok"] when sound; absent when not asked for. */
  integrity?: string[];
}

const INTEGRITY_LINES = 5;

/** What is wrong, one line each, worded for someone reading the server's stderr; empty when nothing is. */
export function findProblems(health: DbHealth): string[] {
  const problems: string[] = [];
  const { schemaVersion, expectedSchemaVersion, memories, orphanVectors, keywordKeys, keywordRows, unsearchable, integrity } = health;

  if (schemaVersion > expectedSchemaVersion) {
    problems.push(`schema version ${schemaVersion} was written by a newer server than this one (expects ${expectedSchemaVersion}); update this checkout`);
  } else if (schemaVersion < expectedSchemaVersion) {
    problems.push(`schema version ${schemaVersion} is older than ${expectedSchemaVersion}, so the upgrade on open did not finish`);
  }
  if (keywordKeys !== memories || keywordRows !== memories) {
    problems.push(`the keyword index has ${keywordRows} rows and ${keywordKeys} keys for ${memories} memories; the next server start rebuilds it`);
  }
  if (orphanVectors > 0) {
    problems.push(`${orphanVectors} vectors belong to no memory`);
  }
  if (unsearchable > 0) {
    problems.push(`${unsearchable} memories can only be found by keyword until they are re-embedded`);
  }
  if (integrity && !(integrity.length === 1 && integrity[0] === 'ok')) {
    const shown = integrity.slice(0, INTEGRITY_LINES).join('; ');
    const more = integrity.length > INTEGRITY_LINES ? ` (and ${integrity.length - INTEGRITY_LINES} more)` : '';
    problems.push(`SQLite's integrity check failed: ${shown}${more}`);
  }
  return problems;
}

/**
 * Checkpoints and logs what is wrong, one line per problem. A failure is logged, not thrown: a damaged
 * page elsewhere shouldn't stop the queries that never touch it.
 */
export function logStartupHealth(db: { health(): DbHealth }, log: (line: string) => void): void {
  try {
    for (const problem of findProblems(db.health())) {
      log(`claude-memory: ${problem}`);
    }
  } catch (err) {
    log(`claude-memory: the startup health check failed: ${(err as Error).message}`);
  }
}
