import { describe, it, expect } from 'vitest';
import { rmSync } from 'fs';
import { toFtsQueries } from './fts-query.js';
import { createTestDb } from './test-helpers.js';

describe('toFtsQueries', () => {
  it('asks for every word, then for any identifier', () => {
    expect(toFtsQueries('Retry on 429 in fetchQuota')).toEqual([
      '"retry" AND "429" AND "fetchquota"',
      '"fetchquota"',
    ]);
  });

  it('leaves three-character identifiers out of the any-identifier fallback', () => {
    expect(toFtsQueries('SMTP API settings')).toEqual(['"smtp" AND "api" AND "settings"', '"smtp"']);
    expect(toFtsQueries('issue 812 retry loop')).toEqual(['"issue" AND "812" AND "retry" AND "loop"']);
    expect(toFtsQueries('E42')).toEqual(['"e42"']);
  });

  it('asks only for every word when the text has no identifier', () => {
    expect(toFtsQueries('big file uploads fail')).toEqual(['"big" AND "file" AND "uploads" AND "fail"']);
  });

  it('recognises identifiers by digits, underscores, inner capitals, all caps, dots and hyphens', () => {
    for (const id of ['E_QUOTA_429', 'v1024', 'fetchQuota', 'CORS', 'host.docker.internal', 'legacy-peer-deps']) {
      expect(toFtsQueries(`explain ${id}`)).toHaveLength(2);
    }
    expect(toFtsQueries('Ends a sentence.')).toHaveLength(1);
  });

  it('searches a dotted or hyphenated identifier whole, so a version number matches', () => {
    expect(toFtsQueries('4.0.1')).toEqual(['"4.0.1"']);
    expect(toFtsQueries('fixed in 4.0.1.')).toEqual(['"fixed" AND "4.0.1"', '"4.0.1"']);
    expect(toFtsQueries('BUILD-7f3a')).toEqual(['"build" AND "7f3a"', '"build" OR "7f3a"']);
    expect(toFtsQueries('a multi-tenant setup')).toEqual(['"multi" AND "tenant" AND "setup"', '"multi" OR "tenant"']);
    expect(toFtsQueries('e.g. a parser')).toEqual(['"parser"']);
    const { db, dir } = createTestDb();
    try {
      db.insertMemory('m1', 'the bug was fixed in release 4.0.1 of the server', 'gotcha');
      db.insertMemory('m2', 'version 4.0.2 changed the schema', 'gotcha');
      db.insertMemory('m3', 'a multi tenant parser quirk', 'gotcha');
      expect(db.searchKeywords('4.0.1', 5)).toEqual(['m1']);
      expect(db.searchKeywords('multi-tenant parser', 5)).toEqual(['m3']);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('asks once when the only word is an identifier', () => {
    expect(toFtsQueries('MAX_COUNT')).toEqual(['"max_count"']);
  });

  it('skips function words, which would match inside unrelated words', () => {
    expect(toFtsQueries('how do I fix the thing in parser')).toEqual(['"fix" AND "parser"']);
    expect(toFtsQueries('what is the')).toEqual([]);
  });

  it('is empty when no word is long enough', () => {
    expect(toFtsQueries('a b ci')).toEqual([]);
    expect(toFtsQueries('')).toEqual([]);
  });

  it('counts code points, not UTF-16 units, toward the minimum', () => {
    expect(toFtsQueries('𝒜b')).toEqual([]);
  });

  it('normalises to NFC and keeps combining marks in the word', () => {
    expect(toFtsQueries('café')).toEqual(['"café"']);
  });

  it('dedups words and caps their number and length', () => {
    expect(toFtsQueries('word Word WORD')).toEqual(['"word"']);
    const many = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
    expect(toFtsQueries(many)[0].split(' AND ')).toHaveLength(16);
    expect(toFtsQueries('x'.repeat(8000))).toEqual([`"${'x'.repeat(64)}"`]);
  });

  it('never lets query syntax through to the index', () => {
    const { db, dir } = createTestDb();
    try {
      db.insertMemory('m1', 'text: NEAR(one two) ^start* "quoted"', 'gotcha', null, null, null, false, 'tags');
      const hostile = ['text : one', 'NEAR(one two)', '^start*', '"unterminated', 'a AND NOT b', 'tags:quoted', '(((', '-- ;',
        '‍‮', '\ud800', '\u0000abc', '́́́', 'x"y"z OR "w'];
      for (const text of hostile) expect(() => db.searchKeywords(text, 5)).not.toThrow();
      expect(db.searchKeywords('quoted', 5)).toEqual(['m1']);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
