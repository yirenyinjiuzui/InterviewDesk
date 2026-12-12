import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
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
