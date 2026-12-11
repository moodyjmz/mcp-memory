import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { MemoryIndex } from './memory-index.js';
import type { MemoryDb } from './db.js';
import { SERVER_INSTRUCTIONS } from './instructions.js';
import { checkStaleness } from './staleness.js';
import { CATEGORIES } from './types.js';
import type { MemoryCategory } from './types.js';
import { scanClaudeFiles, getRecentlyChangedFiles, normaliseRemoteUrl } from './project-utils.js';
import { NOTE_NAME_PATTERN, notesRoot, writeNote } from './notes-dir.js';
import { LIMITS } from './limits.js';
import { findProblems } from './db-health.js';

function getGitSha(file_path: string): string | null {
  try {
    const absPath = path.isAbsolute(file_path) ? file_path : path.resolve(file_path);
    const cwd = path.dirname(absPath);
    return execSync('git rev-parse HEAD', { cwd, encoding: 'utf8', timeout: 5000 }).trim();
  } catch {
    return null;
  }
}

function getGitRootPath(file_path: string): string | null {
  try {
    const absPath = path.isAbsolute(file_path) ? file_path : path.resolve(file_path);
    const cwd = path.dirname(absPath);
    return execSync('git rev-parse --show-toplevel', { cwd, encoding: 'utf8', timeout: 5000 }).trim();
  } catch {
    return null;
  }
}

function getGitRemote(file_path: string): string | null {
  try {
    const absPath = path.isAbsolute(file_path) ? file_path : path.resolve(file_path);
    const cwd = path.dirname(absPath);
    const url = execSync('git remote get-url origin', { cwd, encoding: 'utf8', timeout: 5000 }).trim();
    return normaliseRemoteUrl(url);
  } catch {
    return null;
  }
}

// An explicit project wins over file_path detection, but is normalised the same
// way so an SSH-form or .git-suffixed ID can't split one repo across two IDs.
function resolveProject(project: string | undefined, file_path: string | undefined): string | null {
  if (project) return normaliseRemoteUrl(project);
  return file_path ? getProjectId(file_path) : null;
}

function toRelativePath(file_path: string): string {
  const root = getGitRootPath(file_path);
  if (!root) return file_path;
  const absPath = path.isAbsolute(file_path) ? file_path : path.resolve(file_path);
  const rel = path.relative(root, absPath);
  return rel || file_path;
}

function getProjectId(file_path: string): string | null {
  // Prefer git remote URL (portable), fall back to repo dir name
  return getGitRemote(file_path) || (() => {
    const root = getGitRootPath(file_path);
    return root ? path.basename(root) : null;
  })();
}

export interface ServerDeps {
  db: MemoryDb;
  index: MemoryIndex;
  notesRoot?: () => string;
}

export function createServer({ db, index, notesRoot: getNotesRoot = notesRoot }: ServerDeps): McpServer {
  // Only this process knows it made the backup, so the first summary it serves says so
  let upgradeNotice = db.upgradeBackup
    ? `Tell the user: before upgrading the memory database from schema ${db.upgradeBackup.from} to ${db.upgradeBackup.to}, the server backed it up to ${db.upgradeBackup.path}. To roll back: stop every Claude session, install the older server version, delete memory.db-wal and memory.db-shm, then move the backup to memory.db. Memories stored since the upgrade are lost.`
    : undefined;

  /** How many memories in scope search can't find yet; starts a background re-embed if any. */
  function unsearchable(project?: string): number {
    const count = db.listUnsearchable(project).length;
    if (count > 0) void index.heal();
    return count;
  }

  const server = new McpServer({
    name: 'claude-memory',
    version: '2.0.0',
  }, {
    instructions: SERVER_INSTRUCTIONS,
  });

  // ─── memory_store ────────────────────────────────────────────────────────────

  server.registerTool('memory_store', {
    description: 'Store a fact about the codebase — architectural decisions, conventions, gotchas, preferences, or people. Deduplicates semantically similar memories.',
    inputSchema: {
      text: z.string().max(LIMITS.text).describe('The fact to remember'),
      category: z.enum(CATEGORIES).describe('Category: architecture, convention, gotcha, decision, preference, or person (reviewer/author trust calibration — exempt from LRU eviction)'),
      file_path: z.string().max(LIMITS.path).optional().describe('Related file path. Converted to relative (portable) on storage. Enables staleness detection.'),
      project: z.string().max(LIMITS.project).optional().describe('Project identifier for multi-project filtering'),
      pinned: z.boolean().optional().describe('Pin this memory so it is never evicted. Use for user-provided preferences and permanent facts.'),
      tags: z.array(z.string().max(LIMITS.tag)).max(LIMITS.tags).optional().describe('Keywords/tags to improve search discoverability. These are embedded with the text and keyword-indexed.'),
      load_with: z.array(z.string().max(LIMITS.id)).max(LIMITS.ids).optional().describe('IDs of other memories that should always surface alongside this one. Use when two facts are only useful together.'),
      ephemeral: z.boolean().optional().describe('Mark as session-scoped working state (docker topology, current task spec, validated commands). Shown at top of memory_project_summary. Cleared at session end unless promoted via memory_update.'),
    },
  }, async ({ text, category, file_path, project, pinned, tags, load_with, ephemeral }) => {
    // Auto-detect project from git remote URL if not provided
    const resolvedProject = resolveProject(project, file_path) || undefined;
    const git_sha = file_path ? getGitSha(file_path) : null;
    // Store relative path (portable across machines). Note: staleness detection resolves
    // relative paths against process.cwd() of the MCP server, so it only reliably fires
    // when the server runs from the same project root. Absolute paths are always reliable.
    const storedPath = file_path ? toRelativePath(file_path) : undefined;

    const tagsString = tags?.length ? tags.join(', ') : undefined;
    const loadWithString = load_with?.length ? load_with.join(',') : undefined;

    const result = await index.addFact({
      text,
      category: category as MemoryCategory,
      file_path: storedPath,
      git_sha,
      project: resolvedProject,
      pinned,
      tags: tagsString,
      load_with: loadWithString,
      ephemeral,
    });

    if (!result.stored) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({
            stored: false,
            reason: 'Semantically similar memory already exists',
            existing: result.existing,
            existing_id: result.id,
          }, null, 2),
        }],
      };
    }

    const evicted = result.evicted;
    unsearchable();

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          stored: true,
          id: result.id,
          category,
          file_path: storedPath || null,
          project: resolvedProject || null,
          pinned: pinned || false,
          ephemeral: ephemeral || false,
          tags: tags || null,
          load_with: load_with || null,
          ...(evicted > 0 ? { evicted } : {}),
        }, null, 2),
      }],
    };
  });

  // ─── memory_query ────────────────────────────────────────────────────────────

  server.registerTool('memory_query', {
    description: 'Search memories by meaning and by keyword (exact identifiers, error codes, config keys), fused by rank. Returns the most relevant stored facts, with staleness flags for file-linked memories and keyword_match when a memory contains every query word or one of its identifiers. Also returns also_relevant: memories sharing tags with the results but not semantically close enough to rank — these are often causally related facts you should read alongside the main results. also_relevant is only populated when a project is known (via project or file_path).',
    inputSchema: {
      text: z.string().max(LIMITS.text).describe('What to search for'),
      topK: z.number().int().min(1).max(LIMITS.topK).optional().describe('Number of results to return (default 5)'),
      project: z.string().max(LIMITS.project).optional().describe('Filter results to a specific project'),
      file_path: z.string().max(LIMITS.path).optional().describe('A file in the project — used to auto-detect project if project is not given'),
    },
  }, async ({ text, topK, project, file_path }) => {

    // Auto-detect project from file_path if not explicitly provided (mirrors memory_store behaviour)
    const resolvedProject = resolveProject(project, file_path) || undefined;

    const results = await index.queryFacts(text, topK || 5, resolvedProject);
    const missing = unsearchable(resolvedProject);

    // Track access for eviction
    const ids = results.map(r => r.id);
    db.updateLastAccessed(ids);

    const enriched = results.flatMap(r => {
      // Another session can forget a memory between the search and this read
      const row = db.getMemory(r.id);
      if (!row) return [];
      const staleness = checkStaleness(row.file_path, row.git_sha);

      return [{
        id: r.id,
        text: row.text,
        category: row.category,
        ...(r.score !== undefined ? { score: Math.round(r.score * 1000) / 1000 } : {}),
        ...(r.keyword ? { keyword_match: true } : {}),
        file_path: row.file_path || null,
        project: row.project || null,
        date: row.created_at,
        ...(row.updated_at ? { updated: row.updated_at } : {}),
        tags: row.tags || null,
        load_with: row.load_with ? row.load_with.split(',').map(s => s.trim()) : null,
        stale: staleness.stale,
        ...(staleness.commits_since ? { commits_since: staleness.commits_since } : {}),
        ...(staleness.reason ? { stale_reason: staleness.reason } : {}),
      }];
    });

    // Tag-based also_relevant: memories sharing tags with results but not already returned.
    // Catches causally related facts that are semantically distant.
    const resultIds = new Set(enriched.map(r => r.id));
    const allResultTags = new Set(
      enriched.flatMap(r => r.tags ? r.tags.split(',').map(t => t.trim()).filter(Boolean) : [])
    );

    type AlsoRelevant = { id: string; text: string; category: string; tags: string[] | null; shared_tags: number };
    let alsoRelevant: AlsoRelevant[] = [];

    if (allResultTags.size > 0 && resolvedProject) {
      const allProjectMemories = db.listMemories(undefined, resolvedProject);

      alsoRelevant = allProjectMemories
        .filter(row => !resultIds.has(row.id) && row.tags)
        .map(row => {
          const memTags = row.tags!.split(',').map(t => t.trim()).filter(Boolean);
          const shared = memTags.filter(t => allResultTags.has(t)).length;
          return { row, shared };
        })
        .filter(({ shared }) => shared > 0)
        .sort((a, b) => b.shared - a.shared)
        .slice(0, 3)
        .map(({ row, shared }) => ({
          id: row.id,
          text: row.text,
          category: row.category,
          tags: row.tags ? row.tags.split(',').map(t => t.trim()).filter(Boolean) : null,
          shared_tags: shared,
        }));
    }

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          results: enriched,
          also_relevant: alsoRelevant,
          ...(missing > 0 ? { warning: `${missing} memories can only be found by keyword until they are re-embedded` } : {}),
        }, null, 2),
      }],
    };
  });

  // ─── memory_list ─────────────────────────────────────────────────────────────

  server.registerTool('memory_list', {
    description: 'List stored memories, optionally filtered by category and/or project. No staleness check (use memory_query for that).',
    inputSchema: {
      category: z.enum(CATEGORIES).optional().describe('Filter by category'),
      project: z.string().max(LIMITS.project).optional().describe('Filter by project'),
    },
  }, async ({ category, project }) => {
    const rows = db.listMemories(category as MemoryCategory | undefined, project ? normaliseRemoteUrl(project) : undefined);

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify(rows, null, 2),
      }],
    };
  });

  // ─── memory_health ───────────────────────────────────────────────────────────

  server.registerTool('memory_health', {
    description: 'Check the memory database: schema version, row counts across memories, vectors and the keyword index, a WAL checkpoint, and SQLite\'s integrity check. Returns the facts and a list of problems, empty when there are none. Changes nothing except copying already-committed WAL data into the main file.',
    inputSchema: {},
  }, async () => {
    let report: object;
    try {
      const health = db.health({ integrity: true });
      report = { problems: findProblems(health), ...health };
    } catch (err) {
      // A damaged database can fail the very reads that would describe it
      report = { problems: [`the health check could not read the database: ${(err as Error).message}`] };
    }

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify(report, null, 2),
      }],
    };
  });

  // ─── memory_update ───────────────────────────────────────────────────────────

  server.registerTool('memory_update', {
    description: 'Amend an existing memory — update text, tags, category, file_path, pinned, ephemeral, or load_with without deleting and re-creating. If text or tags change the vector is re-embedded automatically. Use ephemeral: false to promote a session-scoped memory to long-term.',
    inputSchema: {
      id: z.string().max(LIMITS.id).describe('The memory ID to update'),
      text: z.string().max(LIMITS.text).optional().describe('New text (triggers re-embedding)'),
      category: z.enum(CATEGORIES).optional().describe('New category'),
      file_path: z.string().max(LIMITS.path).nullable().optional().describe('New file path (null to clear)'),
      tags: z.array(z.string().max(LIMITS.tag)).max(LIMITS.tags).nullable().optional().describe('Replace tags (null to clear)'),
      pinned: z.boolean().optional().describe('Set pinned status'),
      load_with: z.array(z.string().max(LIMITS.id)).max(LIMITS.ids).nullable().optional().describe('Replace load_with IDs (null to clear). IDs of memories that should always surface alongside this one.'),
      ephemeral: z.boolean().optional().describe('Set to false to promote a session-scoped memory to long-term permanent storage.'),
    },
  }, async ({ id, text, category, file_path, tags, pinned, load_with, ephemeral }) => {

    const existing = db.getMemory(id);
    if (!existing) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({ updated: false, reason: 'Memory not found' }, null, 2),
        }],
      };
    }

    const newTags = tags !== undefined
      ? (tags === null ? null : tags.join(', '))
      : existing.tags;

    const loadWithString = load_with !== undefined
      ? (load_with === null ? null : load_with.join(','))
      : undefined;

    const reEmbedded = await index.updateFact(id, {
      ...(text !== undefined ? { text } : {}),
      ...(category !== undefined ? { category: category as MemoryCategory } : {}),
      ...(file_path !== undefined ? { file_path } : {}),
      ...(tags !== undefined ? { tags: newTags } : {}),
      ...(pinned !== undefined ? { pinned } : {}),
      ...(loadWithString !== undefined ? { load_with: loadWithString } : {}),
      ...(ephemeral !== undefined ? { ephemeral } : {}),
    });

    const updated = db.getMemory(id);
    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          updated: true,
          id,
          text: updated?.text,
          category: updated?.category,
          tags: updated?.tags,
          load_with: updated?.load_with ? updated.load_with.split(',').map(s => s.trim()) : null,
          pinned: updated?.pinned === 1,
          ephemeral: updated?.ephemeral === 1,
          re_embedded: reEmbedded,
        }, null, 2),
      }],
    };
  });

  // ─── memory_forget ───────────────────────────────────────────────────────────

  server.registerTool('memory_forget', {
    description: 'Remove a memory by ID from both vector index and database.',
    inputSchema: {
      id: z.string().max(LIMITS.id).describe('The memory ID to remove'),
    },
  }, async ({ id }) => {

    const existing = db.getMemory(id);
    if (!existing) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({ forgotten: false, reason: 'Memory not found' }, null, 2),
        }],
      };
    }

    db.deleteMemory(id);

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({ forgotten: true, id, text: existing.text }, null, 2),
      }],
    };
  });

  // ─── memory_clear_ephemerals ─────────────────────────────────────────────────

  server.registerTool('memory_clear_ephemerals', {
    description: 'Clear all session-scoped (ephemeral) memories for a project. Use at session end after reviewing which to promote. Removes from both vector index and database.',
    inputSchema: {
      project: z.string().max(LIMITS.project).min(1).optional().describe('Project identifier — only ephemerals for this project are cleared'),
      file_path: z.string().max(LIMITS.path).optional().describe('A file in the project — used to auto-detect project if project is not given'),
    },
  }, async ({ project, file_path }) => {

    const resolvedProject = resolveProject(project, file_path);
    if (!resolvedProject) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({ error: 'Could not determine project. Provide project or file_path.' }, null, 2),
        }],
      };
    }

    const ids = db.clearEphemeralMemories(resolvedProject);

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({ cleared: ids.length, ids, project: resolvedProject }, null, 2),
      }],
    };
  });

  // ─── memory_graph ────────────────────────────────────────────────────────────

  server.registerTool('memory_graph', {
    description: 'Compact table-of-contents view of all memories for a project — IDs, short excerpts, tags, and category grouped together. Use at session start to see what exists before querying. Much lighter than memory_list.',
    inputSchema: {
      project: z.string().max(LIMITS.project).optional().describe('Project identifier. Auto-detected from file_path if not given.'),
      file_path: z.string().max(LIMITS.path).optional().describe('A file in the project — used to auto-detect project if project is not given.'),
    },
  }, async ({ project, file_path }) => {

    const resolvedProject = resolveProject(project, file_path) || undefined;
    if (!resolvedProject) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({ error: 'Could not determine project. Provide project or file_path.' }, null, 2),
        }],
      };
    }

    const all = db.listMemories(undefined, resolvedProject);

    const byCategory: Record<string, Array<{
      id: string;
      excerpt: string;
      tags: string[] | null;
      file_path: string | null;
      pinned: boolean;
      load_with: string[] | null;
    }>> = {};

    for (const row of all) {
      const cat = row.category;
      if (!byCategory[cat]) byCategory[cat] = [];
      byCategory[cat].push({
        id: row.id,
        excerpt: row.text.length > 120 ? row.text.slice(0, 117) + '...' : row.text,
        tags: row.tags ? row.tags.split(',').map(t => t.trim()) : null,
        file_path: row.file_path || null,
        pinned: row.pinned === 1,
        load_with: row.load_with ? row.load_with.split(',').map(s => s.trim()) : null,
      });
    }

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          project: resolvedProject,
          total: all.length,
          by_category: byCategory,
        }, null, 2),
      }],
    };
  });

  // ─── repo_link ───────────────────────────────────────────────────────────────

  server.registerTool('repo_link', {
    description: 'Record a cross-repo relationship — how one project provides, consumes, or depends on another. E.g. "core-lib provides shared types consumed by frontend".',
    inputSchema: {
      source: z.string().max(LIMITS.project).describe('Source project name (the provider)'),
      target: z.string().max(LIMITS.project).describe('Target project name (the consumer)'),
      relationship_type: z.enum(['provides', 'consumes', 'depends_on', 'builds_from', 'extends']).describe('Type of relationship'),
      description: z.string().max(LIMITS.text).describe('What is provided/consumed/shared — be specific'),
      file_path: z.string().max(LIMITS.path).optional().describe('File where the relationship is visible (e.g. the import or config)'),
    },
  }, async ({ source, target, relationship_type, description, file_path }) => {
    const id = db.addRelationship(source, target, relationship_type, description, file_path);

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({ linked: true, id, source, target, relationship_type, description }, null, 2),
      }],
    };
  });

  // ─── repo_unlink ─────────────────────────────────────────────────────────────

  server.registerTool('repo_unlink', {
    description: 'Remove a cross-repo relationship by ID.',
    inputSchema: {
      id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).describe('The relationship ID to remove'),
    },
  }, async ({ id }) => {
    db.removeRelationship(id);

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({ unlinked: true, id }, null, 2),
      }],
    };
  });

  // ─── repo_map ────────────────────────────────────────────────────────────────

  server.registerTool('repo_map', {
    description: 'Show all known cross-repo relationships, optionally filtered by project. Returns how repos connect: what provides what, what depends on what.',
    inputSchema: {
      project: z.string().max(LIMITS.project).optional().describe('Filter to relationships involving this project'),
    },
  }, async ({ project }) => {
    const relationships = db.getRepoMap(project);

    return {
      content: [{
        type: 'text' as const,
        text: relationships.length === 0
          ? JSON.stringify({ relationships: [], message: 'No cross-repo relationships stored yet' }, null, 2)
          : JSON.stringify(relationships, null, 2),
      }],
    };
  });

  // ─── memory_project_summary ──────────────────────────────────────────────────

  server.registerTool('memory_project_summary', {
    description: 'Lightweight project overview for session start: category counts, pinned memories, repo relationships, recently useful memories (by last access), and recently added memories (by creation date). Does NOT return all memories.',
    inputSchema: {
      project: z.string().max(LIMITS.project).optional().describe('Project identifier. Auto-detected from file_path if not given.'),
      file_path: z.string().max(LIMITS.path).optional().describe('A file in the project — used to auto-detect project if project is not given.'),
    },
  }, async ({ project, file_path }) => {

    const resolvedProject = resolveProject(project, file_path) || undefined;
    if (!resolvedProject) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({ error: 'Could not determine project. Provide project or file_path.' }, null, 2),
        }],
      };
    }

    const allMemories = db.listMemories(undefined, resolvedProject);
    const missing = unsearchable(resolvedProject);
    const longTerm = allMemories.filter(r => r.ephemeral === 0);
    const ephemerals = allMemories.filter(r => r.ephemeral === 1);

    // Category counts (long-term only)
    const categoryCounts: Record<string, number> = {};
    for (const row of longTerm) {
      categoryCounts[row.category] = (categoryCounts[row.category] || 0) + 1;
    }

    // Pinned memories (full text, long-term only)
    const pinned = longTerm
      .filter(r => r.pinned === 1)
      .map(r => ({ id: r.id, text: r.text, category: r.category }));

    const excerpt = (text: string) => text.length > 120 ? text.slice(0, 117) + '...' : text;

    // Recently useful: long-term memories that have been accessed, ordered by last access
    const recentlyUseful = [...longTerm]
      .filter(r => r.last_accessed)
      .sort((a, b) => b.last_accessed!.localeCompare(a.last_accessed!))
      .slice(0, 5)
      .map(r => ({ id: r.id, text: excerpt(r.text), category: r.category }));

    // Recently added: newest long-term memories by creation date
    const recentlyAdded = [...longTerm]
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 5)
      .map(r => ({ id: r.id, text: excerpt(r.text), category: r.category }));

    // People: all person-category memories — always surfaced, never evicted
    const people = longTerm
      .filter(r => r.category === 'person')
      .map(r => ({ id: r.id, text: r.text, tags: r.tags ? r.tags.split(',').map(t => t.trim()) : null }));

    // Session state: ephemeral memories with timestamps so Claude can judge staleness
    const sessionState = ephemerals.map(r => ({
      id: r.id,
      text: r.text,
      category: r.category,
      created_at: r.created_at,
      age_hours: Math.round((Date.now() - new Date(r.created_at).getTime()) / 3600000),
      tags: r.tags ? r.tags.split(',').map(t => t.trim()) : null,
    }));

    // Repo relationships
    const relationships = db.getRepoMap(resolvedProject);

    // .claude/ file scan — only when a local file_path is provided
    type ClaudeFileEntry = { rel_path: string; name: string; has_pointer: boolean };
    let claudeFiles: ClaudeFileEntry[] | undefined;
    let memoriesForRecentFiles: Array<{ id: string; text: string; category: string; file_path: string }> | undefined;

    if (file_path) {
      const repoRoot = getGitRootPath(file_path);
      if (repoRoot) {
        // .claude/ drift detection
        const found = scanClaudeFiles(repoRoot);
        if (found.length > 0) {
          claudeFiles = found.map(f => ({
            rel_path: f.rel_path,
            name: f.name,
            has_pointer: allMemories.some(m => m.file_path === f.rel_path),
          }));
        }

        // Git-aware: memories whose file_path matches recently changed files
        const recentFiles = getRecentlyChangedFiles(repoRoot, 20);
        if (recentFiles.length > 0) {
          const recentSet = new Set(recentFiles);
          const matched = allMemories.filter(r =>
            r.file_path && recentSet.has(r.file_path)
          );
          if (matched.length > 0) {
            memoriesForRecentFiles = matched.map(r => ({
              id: r.id,
              text: r.text.length > 120 ? r.text.slice(0, 117) + '...' : r.text,
              category: r.category,
              file_path: r.file_path!,
            }));
          }
        }
      }
    }

    const notice = upgradeNotice;
    upgradeNotice = undefined;

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          ...(notice ? { notice } : {}),
          project: resolvedProject,
          session_state: sessionState,
          total_memories: longTerm.length,
          ...(missing > 0 ? { unsearchable: missing } : {}),
          category_counts: categoryCounts,
          pinned_memories: pinned,
          people: people.length > 0 ? people : undefined,
          recently_useful: recentlyUseful,
          recently_added: recentlyAdded,
          repo_relationships: relationships,
          ...(claudeFiles !== undefined ? { claude_files: claudeFiles } : {}),
          ...(memoriesForRecentFiles !== undefined ? { memories_for_recent_files: memoriesForRecentFiles } : {}),
        }, null, 2),
      }],
    };
  });

  // ─── memory_store_file ───────────────────────────────────────────────────────

  server.registerTool('memory_store_file', {
    description: 'Write a markdown notes file to the server\'s own notes folder and store a pointer memory that links to it. The file lands at <MEMORY_FILES_DIR or ~/.claude-memory/notes>/<org>/<repo>/<name>.md; it is always a new file, never an overwrite; the server builds the path, so this never writes inside a repository or Claude Code config. For files that belong in a repo, use the normal Write tool.',
    inputSchema: {
      name: z.string().regex(NOTE_NAME_PATTERN).describe('File name without extension: lowercase letters, digits and hyphens, max 64 (e.g. "vectra-lost-writes")'),
      content: z.string().max(LIMITS.content).refine(c => Buffer.byteLength(c, 'utf8') <= LIMITS.content, 'content exceeds 512 KiB').describe('Markdown content to write to the file (max 512 KiB)'),
      pointer_text: z.string().max(LIMITS.text).describe('Memory text describing what the file contains — this is what gets searched later'),
      category: z.enum(CATEGORIES).describe('Memory category for the pointer'),
      project: z.string().max(LIMITS.project).optional().describe('Project identifier. Auto-detected from file_path if not given.'),
      file_path: z.string().max(LIMITS.path).optional().describe('A file in the project — used to auto-detect project if project is not given. Not the write target.'),
      pinned: z.boolean().optional().describe('Pin the pointer memory so it is never evicted'),
      tags: z.array(z.string().max(LIMITS.tag)).max(LIMITS.tags).optional().describe('Tags to improve search discoverability of the pointer memory'),
      load_with: z.array(z.string().max(LIMITS.id)).max(LIMITS.ids).optional().describe('IDs of other memories to always surface alongside this pointer'),
      ephemeral: z.boolean().optional().describe('Mark the pointer memory as session-scoped. Use when the file itself is temporary.'),
    },
  }, async ({ name, content, pointer_text, category, project, file_path, pinned, tags, load_with, ephemeral }) => {
    const resolvedProject = resolveProject(project, file_path);
    if (!resolvedProject) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({ written: false, error: 'Could not determine the project — pass project or a file_path inside the repo' }, null, 2),
        }],
      };
    }

    let notePath: string;
    try {
      notePath = writeNote(getNotesRoot(), resolvedProject, name, content);
    } catch (err) {
      return {
        content: [{
          type: 'text' as const,
          text: JSON.stringify({ written: false, error: (err as Error).message }, null, 2),
        }],
      };
    }

    // Store the pointer memory
    const tagsString = tags?.length ? tags.join(', ') : undefined;
    const loadWithString = load_with?.length ? load_with.join(',') : undefined;

    const result = await index.addFact({
      text: pointer_text,
      category: category as MemoryCategory,
      file_path: notePath,
      project: resolvedProject,
      pinned,
      tags: tagsString,
      load_with: loadWithString,
      ephemeral,
    });
    const evicted = result.stored ? result.evicted : 0;
    unsearchable();

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          written: true,
          file_path: notePath,
          memory_stored: result.stored,
          memory_id: result.id,
          category,
          project: resolvedProject,
          ephemeral: ephemeral || false,
          ...(result.stored ? {} : { existing_memory_id: result.id, reason: 'Semantically similar memory already exists' }),
          ...(evicted > 0 ? { evicted } : {}),
        }, null, 2),
      }],
    };
  });

  return server;
}
