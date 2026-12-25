import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { SessionStore } from '../electron/sessions';
import type { SessionsFile } from '../shared/protocol';
import { checkHistoryBackup } from '../tools/check-history-backup';

let dir: string;
let file: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mc-backup-check-')); file = join(dir, '测试 backup.json'); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('counts records without revealing private contents or changing bytes', () => {
  const data = { sessions: [
    { id: 'A', name: 'PRIVATE-NAME', createdAt: 1, turns: [], segments: [{ text: 'PRIVATE-TRANSCRIPT' }] },
    { id: 'B', name: 'PRIVATE-WRITTEN', createdAt: 2, turns: [], workspace: 'written' },
    { id: 'C', name: 'PRIVATE-NOTES-ONLY', createdAt: 3, turns: [], reviewNote: 'PRIVATE-SAVED-NOTES' },
    { id: 'D', name: 'PRIVATE-EMPTY', createdAt: 4, turns: [], reviewNote: '  ' },
  ], currentId: 'A' };
  const bytes = Buffer.from('\ufeff' + JSON.stringify(data, null, 2));
  writeFileSync(file, bytes);
  const result = checkHistoryBackup([file]);
  expect(result.exitCode).toBe(0);
  expect(result.message).toContain('Sessions: 4; interview: 3; written: 1; with transcript: 1; with personal notes: 1; notes only: 1');
  expect(result.message).not.toContain('PRIVATE');
  expect(result.message).not.toContain(file);
  expect(result.message).toContain('transcript segments: 1');
  expect(readFileSync(file)).toEqual(bytes);
  expect(readdirSync(dir)).toEqual(['测试 backup.json']);
});

it('distinguishes missing, empty valid and invalid histories', () => {
  expect(checkHistoryBackup([file]).exitCode).toBe(1);
  expect(readdirSync(dir)).toEqual([]);
  writeFileSync(file, '{"sessions":[],"currentId":null}');
  expect(checkHistoryBackup([file])).toMatchObject({ exitCode: 0, message: expect.stringContaining('Sessions: 0') });
  for (const bytes of [Buffer.from('{"sessions":['), Buffer.from([0xff]), Buffer.from('{"sessions":[null]}')]) {
    writeFileSync(file, bytes);
    expect(checkHistoryBackup([file])).toMatchObject({ exitCode: 1, message: expect.stringContaining('Original file unchanged') });
    expect(readFileSync(file)).toEqual(bytes);
  }
});

it.each([
  ['encoding', Buffer.from([0xff, 0xfe, 0x61, 0x00]), 'not valid UTF-8'],
  ['truncated JSON', Buffer.from('{"sessions":[{"name":"PRIVATE-FRAGMENT"'), 'not complete, valid JSON'],
  ['different JSON file', Buffer.from('{"apiKey":"PRIVATE-TOKEN"}'), 'not valid session history'],
  ['invalid session record', Buffer.from('{"sessions":[{"id":"PRIVATE-ID","name":"PRIVATE-NAME","createdAt":1,"turns":[],"reviewNote":77}]}'), 'not valid session history'],
])('explains %s without printing the file path or its contents', (_, bytes, reason) => {
  writeFileSync(file, bytes);
  const checked = checkHistoryBackup([file]);
  expect(checked.exitCode).toBe(1);
  expect(checked.message).toContain(reason);
  expect(checked.message).not.toContain(file);
  expect(checked.message).not.toContain('PRIVATE');
  expect(checked.message).toContain('Original file unchanged');
  expect(readFileSync(file)).toEqual(bytes);
  expect(readdirSync(dir)).toEqual(['测试 backup.json']);
});

it.each([
  { turns: [{ id: 'A', text: { accidental: 'SYNTHETIC-FRAGMENT' } }] },
  { turns: [{ id: 'A', label: ['not a saved question'] }] },
  { turns: [{ id: 'A', status: 'error', error: { detail: 'SYNTHETIC-FRAGMENT' } }] },
  { scripts: [{ id: 'A', title: { accidental: 'SYNTHETIC-FRAGMENT' }, text: 'Synthetic script' }] },
  { scripts: [{ id: 'A', title: 'Synthetic script', text: { accidental: 'SYNTHETIC-FRAGMENT' } }] },
])('rejects backed-up text values that the review panel cannot render (%j)', (nested) => {
  const bytes = Buffer.from(JSON.stringify({ sessions: [{ id: 'A', name: 'Synthetic history', createdAt: 1, turns: [], ...nested }], currentId: 'A' }));
  writeFileSync(file, bytes);
  const result = checkHistoryBackup([file]);
  expect(result).toMatchObject({ exitCode: 1, message: expect.stringContaining('not valid session history') });
  expect(result.message).not.toContain('SYNTHETIC-FRAGMENT');
  expect(readFileSync(file)).toEqual(bytes);
});

it('rejects a duplicate pinned-script ID without exposing contents or editing the backup', () => {
  const bytes = Buffer.from(JSON.stringify({ sessions: [{ id: 'A', name: 'Synthetic', createdAt: 1, turns: [],
    scripts: [{ id: 'DUPLICATE', title: 'PRIVATE-FIRST', text: 'Fictional first' },
      { id: 'DUPLICATE', title: 'PRIVATE-SECOND', text: 'Fictional second' }] }], currentId: 'A' }));
  writeFileSync(file, bytes);
  expect(checkHistoryBackup([file])).toMatchObject({ exitCode: 1, message: expect.stringContaining('Original file unchanged') });
  expect(checkHistoryBackup([file]).message).not.toMatch(/PRIVATE|DUPLICATE/);
  expect(readFileSync(file)).toEqual(bytes);
});

it('preserves readable legacy turns and refuses to write damaged text over them', () => {
  const history = {
    sessions: [{ id: 'A', name: 'Synthetic history', createdAt: 1, turns: [{ id: 'legacy' }, { id: 'readable', text: '虚构原文' }],
      scripts: [{ id: 'old-script', text: null }, { id: 'readable-script', title: '复盘', text: '可读讲稿' }] }],
    currentId: 'A',
  };
  const bytes = Buffer.from(JSON.stringify(history));
  writeFileSync(file, bytes);
  const store = new SessionStore(file);
  expect(checkHistoryBackup([file]).exitCode).toBe(0);
  expect(store.load()).toEqual(history);
  const damaged = { ...history, sessions: [{ ...history.sessions[0], turns: [{ id: 'bad', text: { nested: 'not text' } }] }] };
  expect(() => store.save(damaged as unknown as SessionsFile)).toThrow(/save refused/i);
  expect(readFileSync(file)).toEqual(bytes);
});

it('rejects a directory and requires exactly one explicit path', () => {
  mkdirSync(file);
  expect(checkHistoryBackup([file])).toMatchObject({ exitCode: 1, message: expect.stringContaining('Unable to read the selected file') });
  expect(checkHistoryBackup([])).toMatchObject({ exitCode: 2, message: expect.stringContaining('npm run --silent check:history-backup --') });
  expect(checkHistoryBackup([file, file]).exitCode).toBe(2);
  expect(checkHistoryBackup([' ']).exitCode).toBe(2);
});

it('warns about a missing selected session without exposing identifiers', () => {
  writeFileSync(file, '{"sessions":[],"currentId":"PRIVATE-ID"}');
  const result = checkHistoryBackup([file]);
  expect(result.exitCode).toBe(0);
  expect(result.message).toContain('WARNING');
  expect(result.message).not.toContain('PRIVATE-ID');
});


it('compares the exact validated backup bytes when an expected SHA-256 is supplied', () => {
  const data = { sessions: [{ id: 'A', name: 'SYNTHETIC-HISTORY', createdAt: 1, turns: [] }], currentId: 'A' };
  const bytes = Buffer.from('\ufeff' + JSON.stringify(data, null, 2).replace(/\n/g, '\r\n'));
  const expected = createHash('sha256').update(bytes).digest('hex').toUpperCase();
  writeFileSync(file, bytes);
  const args = [file, '--expect-sha256', expected];
  const match = checkHistoryBackup(args);
  expect(match).toMatchObject({ exitCode: 0, message: expect.stringContaining('SHA-256 matches') });
  expect(match.message).toContain('Sessions: 1');
  expect(match.message).not.toContain(expected);
  expect(match.message).not.toContain(file);
  expect(match.message).not.toContain('SYNTHETIC-HISTORY');
  expect(readFileSync(file)).toEqual(bytes);
  const changed = Buffer.from(JSON.stringify(data, null, 2));
  writeFileSync(file, changed);
  const mismatch = checkHistoryBackup(args);
  expect(mismatch).toMatchObject({ exitCode: 1, message: expect.stringContaining('SHA-256 does not match') });
  expect(mismatch.message).not.toContain(expected);
  expect(mismatch.message).not.toContain(file);
  expect(readFileSync(file)).toEqual(changed);
  expect(checkHistoryBackup([file])).toMatchObject({ exitCode: 0, message: expect.not.stringContaining('SHA-256') });
  expect(readdirSync(dir)).toEqual(['测试 backup.json']);
});

it('does not accept malformed history with a matching checksum or malformed checksum options', () => {
  const bytes = Buffer.from('{"sessions":[');
  const hash = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(file, bytes);
  expect(checkHistoryBackup([file, '--expect-sha256', hash]))
    .toMatchObject({ exitCode: 1, message: expect.stringContaining('not complete, valid JSON') });
  for (const args of [[file, '--expect-sha256'], [file, '--expect-sha256', 'not-a-checksum'], [file, '--sha256', hash]]) {
    expect(checkHistoryBackup(args).exitCode).toBe(2);
  }
  expect(readFileSync(file)).toEqual(bytes);
});

it('refuses duplicate JSON members even with the correct original checksum, without reading out contents', () => {
  const bytes = Buffer.from('{"sessions":[{"id":"A","name":"PRIVATE-FIRST","createdAt":1,"turns":[]}],"sessions":[{"id":"B","name":"PRIVATE-SECOND","createdAt":2,"turns":[]}],"currentId":"B"}');
  writeFileSync(file, bytes);
  const result = checkHistoryBackup([file, '--expect-sha256', createHash('sha256').update(bytes).digest('hex')]);
  expect(result.exitCode).toBe(1);
  expect(result.message).toContain('Original file unchanged');
  expect(result.message).not.toContain('PRIVATE-');
  expect(readFileSync(file)).toEqual(bytes);
});
