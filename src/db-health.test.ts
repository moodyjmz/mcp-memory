import { describe, it, expect, vi } from 'vitest';
import { findProblems, logStartupHealth, type DbHealth } from './db-health.js';

const sound: DbHealth = {
  schemaVersion: 3,
  expectedSchemaVersion: 3,
  memories: 10,
  vectors: 10,
  orphanVectors: 0,
  keywordKeys: 10,
  keywordRows: 10,
  unsearchable: 0,
  checkpoint: { busy: false, walFrames: 40, checkpointedFrames: 40 },
  files: { database: { bytes: 4096, modified: '2026-12-10T00:00:00.000Z' }, wal: null },
  integrity: ['ok'],
};

const problems = (change: Partial<DbHealth>) => findProblems({ ...sound, ...change });

describe('findProblems', () => {
  it('finds nothing wrong with a sound database', () => {
    expect(findProblems(sound)).toEqual([]);
    expect(problems({ integrity: undefined })).toEqual([]);
  });

  it('ignores the WAL file size and dates, which say nothing about a backlog', () => {
    expect(problems({ files: { database: { bytes: 4096, modified: '2020-01-01T00:00:00.000Z' }, wal: { bytes: 4_000_000, modified: '2026-12-10T00:00:00.000Z' } } })).toEqual([]);
  });

  it('tells a newer schema from an unfinished upgrade', () => {
    expect(problems({ schemaVersion: 4 })).toEqual(['schema version 4 was written by a newer server than this one (expects 3); update this checkout']);
    expect(problems({ schemaVersion: 2 })).toEqual(['schema version 2 is older than 3, so the upgrade on open did not finish']);
  });

  it('finds a keyword index out of step by keys or by rows', () => {
    expect(problems({ keywordKeys: 9 })).toEqual(['the keyword index has 10 rows and 9 keys for 10 memories; the next server start rebuilds it']);
    expect(problems({ keywordRows: 11 })).toHaveLength(1);
  });

  it('finds vectors with no memory, and memories without a current vector', () => {
    expect(problems({ orphanVectors: 2 })).toEqual(['2 vectors belong to no memory']);
    expect(problems({ unsearchable: 3 })).toEqual(['3 memories can only be found by keyword until they are re-embedded']);
  });

  it('reports the checkpoint as a fact, never as a problem: a reader can hold back any number of frames', () => {
    expect(problems({ checkpoint: { busy: false, walFrames: 5000, checkpointedFrames: 0 } })).toEqual([]);
    expect(problems({ checkpoint: { busy: true, walFrames: -1, checkpointedFrames: -1 } })).toEqual([]);
  });

  it('reports a failed integrity check, at most five lines of it', () => {
    const lines = Array.from({ length: 7 }, (_, i) => `row ${i} missing from index`);
    expect(problems({ integrity: lines })).toEqual([
      "SQLite's integrity check failed: row 0 missing from index; row 1 missing from index; row 2 missing from index; row 3 missing from index; row 4 missing from index (and 2 more)",
    ]);
    expect(problems({ integrity: ['row 0 missing from index', 'row 1 missing from index'] })).toEqual([
      "SQLite's integrity check failed: row 0 missing from index; row 1 missing from index",
    ]);
  });
});

describe('logStartupHealth', () => {
  it('logs each problem on its own line', () => {
    const log = vi.fn();
    logStartupHealth({ health: () => ({ ...sound, orphanVectors: 1, unsearchable: 2 }) }, log);
    expect(log.mock.calls).toEqual([
      ['claude-memory: 1 vectors belong to no memory'],
      ['claude-memory: 2 memories can only be found by keyword until they are re-embedded'],
    ]);
  });

  it('logs nothing for a sound database', () => {
    const log = vi.fn();
    logStartupHealth({ health: () => sound }, log);
    expect(log).not.toHaveBeenCalled();
  });

  it('logs a failing check instead of throwing it', () => {
    const log = vi.fn();
    expect(() => logStartupHealth({ health: () => { throw new Error('database disk image is malformed'); } }, log)).not.toThrow();
    expect(log).toHaveBeenCalledWith('claude-memory: the startup health check failed: database disk image is malformed');
  });
});
