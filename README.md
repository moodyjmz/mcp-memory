# claude-memory-mcp

[![CI](https://github.com/moodyjmz/mcp-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/moodyjmz/mcp-memory/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/moodyjmz/mcp-memory/graph/badge.svg)](https://codecov.io/gh/moodyjmz/mcp-memory)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A local MCP (Model Context Protocol) server that gives Claude Code persistent, searchable memory across conversations. Stores facts about codebases — architecture, conventions, gotchas, decisions, and preferences — using semantic embeddings for retrieval and git-based staleness detection.

## Architecture

```
src/
  server.ts          MCP entry point: opens the store, connects stdio, starts healing
  create-server.ts   Tool definitions (createServer), testable without stdio
  embeddings.ts      Local embedding model (Xenova/all-MiniLM-L6-v2, 384-dim)
  memory-index.ts    Embedding side: store, update, query, re-embed unsearchable memories
  db.ts              SQLite store: memories, their vectors, dedup, eviction, migrations
  vectors.ts         Vector encoding, cosine similarity, top-k
  staleness.ts       Git log-based staleness detection for file-linked memories
  types.ts           Shared type definitions
```

Data is stored in `~/.claude-memory/` (separate from source code):
- `memory.db` — SQLite database (WAL mode) holding memories and their vectors
- `vector_index/` — the index used up to 4.0.0; no longer read or written, kept as the rollback path

## Tools

| Tool | Description |
|------|-------------|
| `memory_store` | Store a fact. Deduplicates via cosine similarity (0.85 threshold) within the same project. Captures git SHA for file-linked memories. Auto-detects project from git root. Accepts optional `tags` and `load_with` arrays. |
| `memory_update` | Amend an existing memory — update text, tags, category, file_path, pinned, or load_with without deleting and re-creating. Re-embeds automatically if text or tags change. |
| `memory_query` | Semantic and keyword search, fused by rank. Returns `{ results, also_relevant }` — results are the top-K matches in fused rank order, with staleness flags, a cosine `score` (left out for a keyword-only match whose vector is being re-embedded), `keyword_match` when the memory contains every word of the query or one of its identifiers, and `updated` once its text, tags, category or file path has been edited; also_relevant are tag-matched memories not in the main results (often causally related). Accepts `file_path` to auto-detect project (mirrors `memory_store`). Adds a `warning` while any memories in scope can only be found by keyword. |
| `memory_graph` | Compact table-of-contents of all project memories grouped by category, with 120-char excerpts, tags, and load_with. Use at session start to see everything that exists before querying. |
| `memory_list` | List memories filtered by category and/or project. Returns full rows. |
| `memory_forget` | Remove a memory and its vector by ID. |
| `memory_clear_ephemerals` | Bulk-clear all session-scoped memories for a project. Use at session end after reviewing which to promote. Accepts `file_path` to auto-detect project (mirrors `memory_store`). |
| `repo_link` | Record a cross-repo relationship (provides, consumes, depends_on, builds_from, extends). |
| `repo_unlink` | Remove a cross-repo relationship by ID. |
| `repo_map` | Show all known cross-repo relationships, optionally filtered by project. |
| `memory_project_summary` | Lightweight project overview for session start: category counts, pinned memories, repo relationships, `recently_useful` (top 5 by last access — what was helpful before), and `recently_added` (top 5 by creation date — what's new). Includes `unsearchable` while any memories have no current vector. Full text via `memory_query`. |
| `memory_health` | Check the database: schema version, counts of memories, vectors, orphaned vectors and keyword index rows, a WAL checkpoint and its result, and SQLite's `integrity_check`. Returns the facts and `problems`, an empty list when nothing is wrong. Changes nothing but copying committed WAL data into the main file. |
| `memory_store_file` | Write a markdown notes file and store a pointer memory to it. Takes a `name`; the server creates `<MEMORY_FILES_DIR or ~/.claude-memory/notes>/<org>/<repo>/<name>.md` and never writes inside repositories or Claude Code config. |

### Categories

`architecture` · `convention` · `gotcha` · `decision` · `preference` · `relationship`

### Cross-Repo Knowledge

Use `repo_link` to record how projects relate — e.g. "core-lib provides shared types consumed by frontend". These relationships are stored in a dedicated table (not the vector index) for fast structured queries. Use `repo_map` to see all connections for a project.

### Tags

`memory_store` and `memory_update` accept an optional `tags` array of keywords to improve search discoverability. Tags are embedded alongside the memory text into the vector and indexed for keyword search, so queries matching tag terms score higher — even when those words don't appear in the memory itself. They also drive `also_relevant` in `memory_query`.

```json
{
  "text": "Rate limiter uses a sliding window algorithm with Redis sorted sets",
  "category": "architecture",
  "tags": ["throttling", "API", "backpressure", "quota", "429"]
}
```

Tags are stored as a comma-separated string in SQLite and returned in `memory_query` results.

### Coupling memories with `load_with`

When two facts are only useful together — e.g. a root cause and its implication — mark them with each other's IDs via `load_with`. They'll surface together in `memory_query` results as part of the `also_relevant` set.

```json
{
  "text": "copy:images-app reads from source tree, not BUILD_ROOT",
  "category": "gotcha",
  "tags": ["grunt", "deploy", "images"],
  "load_with": ["<id-of-the-deploy-theme-images-memory>"]
}
```

Use `memory_update` to add `load_with` to existing memories when you discover coupling mid-session rather than having to predict it at store-time.

### also_relevant in memory_query

`memory_query` returns `{ results, also_relevant }`. The `also_relevant` array contains up to 3 memories that share tags with the main results but weren't semantically close enough to rank. These are often causally related facts with different vocabulary — the kind semantic search alone would miss. Full memory text is returned (not excerpts), so no follow-up call is needed.

Only populated when the results have tags and a project is known (via `project` or `file_path`).

### Ephemeral memory

Use `ephemeral: true` on `memory_store` for session-scoped working state that shouldn't pollute long-term knowledge — current task spec, docker/infra topology, validated commands with git SHAs. Ephemerals:

- Appear in `session_state` at the top of `memory_project_summary` with timestamps and `age_hours`, so you can immediately see prior-session state and judge what to keep
- Are **never evicted** mid-session (excluded from the LRU eviction queue)
- Survive context compaction inside a session
- Are reviewed at session end: promote to long-term with `memory_update { ephemeral: false }` or bulk-clear with `memory_clear_ephemerals`

At session start, if stale ephemerals from a previous session are detected, Claude will surface them and ask whether to promote or clear.

```json
{
  "text": "API service runs from eurooffice repo; DB mounts from /data/pg-vol in the infra-docker image",
  "category": "architecture",
  "ephemeral": true,
  "tags": ["docker", "volumes", "infra"]
}
```

#### Complex topology docs

For multi-repo or docker setups too detailed to condense into a single memory, write a `.claude/<topic>.md` file in the project (e.g. `.claude/docker-topology.md`) and store an ephemeral memory pointing to it:

```json
{
  "text": "Docker topology for eurooffice dev stack documented in .claude/docker-topology.md",
  "category": "architecture",
  "ephemeral": true
}
```

The markdown file ships in PRs, survives session end, and lets you resurrect the exact setup immediately when a bug is raised weeks later — without reconstructing it from scratch.

### Eviction

Memories are automatically evicted when the count exceeds `maxMemories` (default 2000). Least-recently-accessed memories are removed first. **Pinned memories are never evicted** — use `pinned: true` on `memory_store` for permanent facts and user preferences. Configure via environment variable:

- `MEMORY_MAX_COUNT` — max stored memories (default 2000). Must be a positive whole number; the server refuses to start on anything else.

### Notes folder

`memory_store_file` creates notes at `~/.claude-memory/notes/<org>/<repo>/<name>.md`, a folder only the server writes to. A project without an org goes under `_local/<name>/`. Set `MEMORY_FILES_DIR` to use a different root, e.g. `~/cm-findings`. Be aware that the caller chooses the project, so a tool call can then create new files in any `<org>/<repo>` folder under that root.

cm-findings written by Claude with its own Write tool (plus a `memory_store` pointer) is unaffected. That path goes through Claude Code's permission rules and diff view.

### Project Scoping

When storing a memory with a `file_path`, the project is auto-detected from the git repository root name. You can also pass `project` explicitly. `memory_query` accepts an optional `project` filter to scope results.

## Setup

```bash
npm ci --legacy-peer-deps
npm run setup
```

`--legacy-peer-deps` gets past a peer conflict in the HuggingFace dependency tree. CI builds and tests on Node 26. `better-sqlite3` is compiled for the Node that installs it, and setup registers whichever `node` is on your `PATH`, so install and run setup under the same Node.

This builds the TypeScript, registers the MCP server globally with Claude Code, serves memory usage instructions through the MCP `instructions` field (and removes the block earlier versions wrote into `~/.claude/CLAUDE.md`), configures tool permissions for autonomous access, and installs session hooks — so Claude proactively stores and recalls knowledge across sessions.

Verify with `claude mcp list` or `/mcp` inside a session.

### Manual registration

If you prefer to register manually instead of using the setup script:

```bash
npm run build

# Global (all projects)
claude mcp add memory -s user $(which node) /path/to/claude-memory/dist/server.js

# Single project
claude mcp add memory $(which node) /path/to/claude-memory/dist/server.js
```

## Usage

After `npm run setup`, Claude will use memory automatically. The session hooks remind it to load context at the start of each conversation and to persist findings before the session ends or the context compacts. No prompting needed for the basics.

### Permissions

The setup script adds all memory tools to the `allow` list in `~/.claude/settings.json` so Claude can store and query without interrupting you for approval. If you skipped `setup.sh`, add them manually — see the [Claude Code Hooks](#claude-code-hooks) section.

### Let Claude store things as it goes

Claude will typically store non-obvious facts as it discovers them — gotchas, architectural constraints, cross-repo dependencies. If you notice it hasn't, a nudge is enough:

> "Remember that"  
> "Store that as a gotcha"  
> "Save the fact that X so you know next time"

### Inline updates

Claude updates memories as it works — no prompting needed. When it reads a file or sees output that contradicts or refines a stored memory, it will flag it in one sentence and offer to update or forget the memory before continuing:

> "That doesn't match my stored memory about X — want me to update it?"

This is the primary mechanism. Most memory hygiene happens here, at the moment the discrepancy is visible and the context is fresh.

### End-of-session retro

At natural task boundaries — when you confirm something works, create a PR, or shift to a new topic — Claude will check whether there are unstored learnings and ask:

> "Worth a quick retro before we move on?"

Say yes for a brief capture of anything not already stored. Say no to skip. The session-end hook is a backstop: if no retro has been offered yet, Claude will ask once more as the session closes.

You can also trigger a retro explicitly any time:

> "Before we finish — what did you learn today that's worth remembering?"

It's especially useful after debugging sessions, architecture discussions, or a change of direction — capturing not just what you built but why you didn't go the other way. That reasoning is hard to reconstruct from git history.

### What's worth storing

Good candidates: architecture decisions and their rationale, non-obvious conventions, gotchas that wasted time, cross-repo relationships, environment quirks, and your working preferences.

Not worth storing: things derivable from reading the code, git history, in-progress task state, or anything already in a README or doc file.

## Development

```bash
npm run build           # Compile TypeScript to dist/
npm run dev             # Watch mode
npm test                # Run tests (vitest)
npm run test:coverage   # Run tests with coverage report
npm run test:watch      # Watch mode tests
npm run bench           # Search latency at 10k memories (budget: 50 ms per query)
npm run release         # Cut a new release (bumps version, generates changelog, tags, pushes, creates GitHub Release)
```

Releases use [release-it](https://github.com/release-it/release-it) with conventional-changelog. Commit messages following the `feat:`, `fix:`, `docs:` etc. convention are automatically grouped into the `CHANGELOG.md` and the GitHub Release notes.

Releases are cut automatically by the `release.yml` GitHub Actions workflow on every push to `main` — no manual step needed. `feat:` commits bump the minor version, `fix:` bumps patch, and `BREAKING CHANGE` bumps major. Pushes with only `docs:`/`chore:` commits are skipped. To cut a release manually instead, run `npm run release` from `main`.

## How it works

Every Claude session runs its own server process, and all of them share `memory.db`. SQLite's locking keeps them consistent: a memory stored in one session is immediately searchable, and deduplicated against, in every other.

1. **Store**: Text plus tags is embedded locally first. Then one transaction checks the best match in the same project, ignoring ephemerals when the new memory is durable (cosine > 0.85 = duplicate; a memory not yet re-embedded counts as a duplicate only on identical text), inserts the memory and its vector, and evicts if over the limit, never the new memory.
2. **Update**: Fields update in place. If text or tags change, the vector is re-embedded and written in the same transaction, but only if the memory still reads as it did when embedding started.
3. **Query**: Input is embedded and scored against every stored vector (optionally filtered by project) by cosine similarity, skipping vectors embedded from text a memory no longer has. Separately, a SQLite FTS5 trigram index finds memories whose text or tags contain every query word of 3+ characters as a substring, or failing that any identifier of 4+ characters in the query (a three-character one is a substring of too many unrelated words); a dotted or hyphenated identifier such as `4.0.1`, whose pieces are each too short to search, is searched whole — exact identifiers, error codes and config keys the embedding model blurs. Matching any single word instead would let one shared common word outrank the best match by meaning. The two top-50 lists are merged by reciprocal rank fusion; the matching rows add metadata and staleness. Tag-based `also_relevant` is computed from all project memories sharing tags with the results.
4. **Graph**: `memory_graph` lists all project memories grouped by category — no vector lookup needed.
5. **Forget**: Deleting a memory deletes its vector and its keyword index entry (SQLite triggers, so writes by any server version keep both in step).
6. **Heal**: Memories with no vector, or one embedded from other text, are re-embedded in the background after startup and whenever a store, query or summary finds any.
7. **Checkpoint and check**: On startup the server copies committed WAL data into `memory.db` (a PASSIVE checkpoint, which never waits on another session) and runs the checks `memory_health` runs, bar the integrity check, logging any problem to stderr. SQLite's on-close checkpoint only runs for the last connection, which rarely closes while other sessions are open, so this catches `memory.db` up at each start. It does not keep it current: during a session the main file still lags until the next start or SQLite's own checkpoint at 1000 WAL pages, and a session mid-read holds back the frames it still needs. Back up through SQLite (see Gotchas), not by copying `memory.db`.

The embedding model (`Xenova/all-MiniLM-L6-v2`) runs locally — no API calls. It loads lazily on first use (~30MB download, cached after that).

## Security

### Prompt injection → shell execution: the core attack surface

This server stores content that Claude encounters in the wild (code, docs, README text) and later acts on that stored content to run git commands (staleness detection). That creates a path:

> malicious content in repo → prompt injection tricks Claude into calling `memory_store` with a crafted `file_path` → stored value later used in a git invocation → arbitrary code execution

**The rule for contributors**: any code that reads `file_path`, `git_sha`, or any other stored value and passes it to a subprocess must use `spawnSync` / `execFile` with an explicit args array — never string interpolation into a shell command. The shell never sees user-controlled data that way.

```ts
// WRONG — file_path or git_sha in the string = shell injection risk
execSync(`git log ${git_sha}..HEAD -- "${filename}"`);

// RIGHT — args array, no shell involved
spawnSync('git', ['log', `${git_sha}..HEAD`, '--', filename]);
```

`staleness.ts` is the main place this matters today. `server.ts` runs fixed git commands with only `cwd` derived from user input — `cwd` affects the working directory but is not part of the command string, so those calls are safe.

### SHA validation

Before any stored `git_sha` is used as a git revision, `staleness.ts` validates it matches `/^[0-9a-f]{7,64}$/i`. Values that fail — including anything with `;`, spaces, or shell metacharacters — are silently rejected, returning `{ stale: false }`. Any future code using stored SHAs as git args should apply the same check.

### Data directory permissions

On every start the server sets `umask 077` and chmods `~/.claude-memory/` to `0700`, and `memory.db`, its `-wal`/`-shm` sidecars and the old `vector_index/index.json` to `0600`. This means installs created before a fix are tightened too. Memories can contain sensitive context about codebases and personal workflows, so they must not be readable by other local accounts. Notes written by `memory_store_file` are `0600`, in folders created `0700`.

### File writes

`memory_store_file` is the only tool that writes files. The caller passes a `name` (`^[a-z0-9][a-z0-9-]{0,63}$`), never a path. The server builds the path under the notes root, refuses a folder that resolves outside the root through a symlink, and only ever creates new files: an existing note (including a differently-cased one on a case-insensitive filesystem, or a symlink) is never overwritten, and the call fails with "already exists, choose another name". Tool-initiated writes never land in a repository or in Claude Code's config, where they would become instructions for later sessions. Files that belong in a repo should be written with Claude Code's own Write tool, where its permission rules and diff view apply.

### Input limits

Every string and array argument has an upper bound (`src/limits.ts`): text 8,000 characters, notes content 512 KiB, 32 tags of 64 characters, 32 `load_with` IDs, and `topK` 1-50. Characters are Unicode code points, not UTF-16 units: 😀 counts as one, but flag, skin-tone and joined emoji count as several. Notes content is capped in bytes of UTF-8. Oversized input is rejected, not truncated. `src/limits.test.ts` fails when a single-line `z.string()`, `z.array()` or `z.number()` argument in `create-server.ts` has no `.max()` or `.regex()`.

## Dependencies

**Runtime:**
- `@modelcontextprotocol/sdk` — MCP server framework
- `@huggingface/transformers` — local embedding inference (pins its own `onnxruntime-node`)
- `better-sqlite3` — SQLite bindings (memories and vectors)
- `zod` — tool argument schemas and limits

**Development:**
- `typescript` — type safety
- `vitest` — test runner
- `@types/better-sqlite3`, `@types/node` — type definitions

## Claude Code Hooks

Optional hooks to nudge Claude into using memory at the right moments. The `npm run setup` script installs these automatically — it copies the hook scripts to `~/.claude/hooks/` and adds the hooks and tool permissions to `~/.claude/settings.json`.

To install manually instead:

```bash
cp hooks/*.sh ~/.claude/hooks/
chmod +x ~/.claude/hooks/*.sh
```

Then add the hook config and memory tool permissions to `~/.claude/settings.json`:

```json
{
  "permissions": {
    "allow": [
      "mcp__memory__memory_store",
      "mcp__memory__memory_update",
      "mcp__memory__memory_query",
      "mcp__memory__memory_graph",
      "mcp__memory__memory_list",
      "mcp__memory__memory_forget",
      "mcp__memory__memory_clear_ephemerals",
      "mcp__memory__memory_project_summary",
      "mcp__memory__memory_health",
      "mcp__memory__repo_link",
      "mcp__memory__repo_unlink",
      "mcp__memory__repo_map"
    ]
  },
  "hooks": {
    "SessionStart": [
      {
        "hooks": [{ "type": "command", "command": "bash ~/.claude/hooks/session-start.sh", "timeout": 5 }]
      }
    ],
    "PreCompact": [
      {
        "hooks": [{ "type": "command", "command": "bash ~/.claude/hooks/pre-compact.sh", "timeout": 5 }]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [{ "type": "command", "command": "bash ~/.claude/hooks/session-end.sh", "timeout": 5 }]
      }
    ]
  }
}
```

| Hook | Event | What it does |
|------|-------|-------------|
| `session-start.sh` | SessionStart | Detects project from git, reminds Claude to call `memory_project_summary`; reports the project's `cm-findings` location and finding count (see below) |
| `pre-compact.sh` | PreCompact | Warns Claude to store learnings before context is compressed |
| `session-end.sh` | SessionEnd | If no retro has been offered yet this session, prompts Claude to ask the user before closing; also runs a cm-findings retro against recent commits |

All hooks output colour-coded console messages (cyan/red/yellow) for visibility.

### cm-findings location

`session-start.sh` and `session-end.sh` both compute the same canonical location for a project's investigation notes: `~/cm-findings/<org>/<repo>/`, derived from `git remote get-url origin` (works for both SSH and HTTPS remotes). A repo with no remote yet falls back to `~/cm-findings/_local/<dirname>/`. The logic is shared via `hooks/lib/cm-findings-path.sh`, sourced by both hooks.

This lives **outside** every repo on purpose — no `.gitignore` entry needed, and no per-project setup. It also means two unrelated repos that happen to share a name (e.g. two different projects both named `server`) never collide, since they're namespaced by org.

## Upgrading

```bash
git pull && npm ci --legacy-peer-deps && npm run setup
```

`setup.sh` builds but doesn't install dependencies, so run `npm ci` first. Then restart every Claude session: a running server keeps its old code, against the same shared database, until its session ends. To check what new sessions will start, run `claude mcp get memory`.

`setup.sh` builds the TypeScript, re-registers the MCP server, removes the old `~/.claude/CLAUDE.md` instructions block if present, and merges any new tool permissions into `settings.json`. Running it again on an existing install is safe and idempotent. The memory instructions now come from the server's MCP `instructions` field (`src/instructions.ts`), which Claude Code keeps in context even when the memory tools are deferred. Subagents no longer carry the CLAUDE.md block; whether they receive server instructions isn't documented. Installs from before this change keep the CLAUDE.md block until setup is re-run.

**Database** — no action needed. New columns (`tags`, `load_with`, etc.) are added automatically via `ALTER TABLE` migrations on first startup. Existing memories are untouched.

**After 4.0.1: keyword index and edit timestamps (schema version 3).** On first start the server adds a keyword index (`memories_fts`, `memory_fts_keys`), an `updated_at` column and the triggers that maintain them, in one transaction; a few hundred memories take well under a second. No re-embedding.

- **A backup comes first.** Before changing anything, the first server to open an older file copies it to `memory.db.pre-schema-3`, rows still in the `-wal` file included, and reports the path in stderr and in its first `memory_project_summary`. An older backup there is replaced, so it always holds the file as it was just before the last upgrade attempt. If the copy fails, the server refuses to upgrade and exits with the reason. The backup keeps every memory as it was, including any you later forget: delete it once you no longer need the rollback.
- **Rolling back to 4.0.1 is safe.** It opens and writes the migrated file, and the triggers keep the index and `updated_at` current for its writes too. To return to the file as it was before the upgrade instead, stop every Claude session, install 4.0.1, delete `memory.db-wal` and `memory.db-shm`, and move `memory.db.pre-schema-3` to `memory.db`; memories stored since the upgrade are lost. Skipping the sidecar delete replays the newer WAL over the backup or corrupts it.
- **Anything else that writes `memory.db`** (a `sqlite3` shell, a script) needs SQLite with FTS5 and the trigram tokenizer's `remove_diacritics` option (3.45+); without them every write to `memories` fails. Reads are unaffected.

**After 4.0.0: vectors move into `memory.db`.** Versions up to 4.0.0 kept vectors in `vector_index/index.json`, which every session cached and rewrote whole, so sessions lost each other's writes and some memories became unsearchable. On first start the new version re-embeds every memory that has no vector, in the background: a few hundred memories take about 4 s on Apple Silicon, model load included.

- **Restart every Claude session after upgrading.** A session still running the old version keeps reading and writing only `index.json`: it can't find memories stored by upgraded sessions, and memories it stores have no vector until an upgraded server re-embeds them.
- **Rolling back loses data.** `index.json` stays on disk unchanged, but the new version never writes to it. After a downgrade, memories stored since the upgrade are missing from search, and memories forgotten since can come back in search results.

**v4: `memory_store_file` takes `name` instead of `file_path` (breaking).** It used to write to a caller-chosen `.claude/*.md` path. It now creates `~/.claude-memory/notes/<org>/<repo>/<name>.md` (see `MEMORY_FILES_DIR`), never overwrites, and `file_path` is only a hint for detecting the project. Callers passing the old `file_path`-only form get a schema error. Files written by older versions stay where they are.

**v3 — cm-findings moved outside the repo (breaking):** prior versions kept `cm-findings/` inside each repo's own root, gitignored. It now lives at `~/cm-findings/<org>/<repo>/` instead — this was never actually "transportable" while gitignored (it couldn't leave the machine that wrote it), and an in-repo location doesn't work for a multi-repo workspace where several checkouts share one findings pool. If you have existing `<repo>/cm-findings/` directories, migrate their contents by hand to `~/cm-findings/<org>/<repo>/` (check `git remote get-url origin` for the exact org/repo) — `session-start.sh` will flag any old-style directory it finds and remind you to move it. Re-run `npm run setup` to pick up the updated hooks and CLAUDE.md instructions; nothing in the database is affected.

## Gotchas

- **Build before first use** — the server runs from `dist/`, not `src/`. You must run `npm run build` after cloning or the server won't start.
- **nvm users** — `$(which node)` captures the active nvm node path at registration time. If you switch node versions later, the MCP registration will break. Consider using a `.nvmrc` with `nvm exec` or the full versioned path.
- **Native module (`better-sqlite3`)** — compiles on `npm install`. If you change CPU architecture (e.g., x86 to ARM Mac) or jump major node versions, run `npm rebuild`.
- **Tests don't touch `dist/`** — forked test workers run a copy compiled to `node_modules/.cache/claude-memory-test-dist`, so running the tests in the checkout a server is registered from doesn't change what it runs. Only `npm run build` does.
- **Back up through SQLite, not by copying `memory.db`** — recent writes can still be only in `memory.db-wal`, so a copy of the main file alone can miss them. Use `(umask 077; sqlite3 ~/.claude-memory/memory.db ".backup '/path/to/backup.db'")`, which reads through the WAL; the `umask` keeps the copy owner-only, like the database itself.
- **First run downloads ~30MB** — the embedding model (`Xenova/all-MiniLM-L6-v2`) is fetched and cached locally on first `memory_store` or `memory_query`. Subsequent runs are fast.
