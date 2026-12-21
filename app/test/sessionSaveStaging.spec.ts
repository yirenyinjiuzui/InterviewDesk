import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { beforeRename } = vi.hoisted(() => ({ beforeRename: vi.fn() }));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, renameSync: (...args: Parameters<typeof actual.renameSync>) => {
    beforeRename();
    return actual.renameSync(...args);
  } };
});
import { SessionStore } from '../electron/sessions';

let dir: string;
let archive: string;
const original = { currentId: 'A', sessions: [
  { id: 'A', name: 'Fictional A', createdAt: 1, turns: [], reviewNote: '原笔记 A' },
  { id: 'B', name: 'Fictional B', createdAt: 2, turns: [], reviewNote: '原笔记 B' },
] };
const revised = { ...original, sessions: [
  { ...original.sessions[0], reviewNote: '本轮虚构草稿，不应残留在临时文件' },
  original.sessions[1],
] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'interview-staging-'));
  archive = join(dir, 'sessions.json');
  writeFileSync(archive, JSON.stringify(original));
  beforeRename.mockReset();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('reports rename failure, preserves both saved sessions, cleans only its own staging file, and can retry', () => {
  const store = new SessionStore(archive);
  const before = readFileSync(archive);
  expect(store.load()).toEqual(original);
  beforeRename.mockImplementationOnce(() => { throw new Error('synthetic rename denied'); });
  expect(() => store.save(revised)).toThrow('synthetic rename denied');
  expect(readFileSync(archive)).toEqual(before);
  expect(readdirSync(dir)).toEqual(['sessions.json']);
  store.save(revised);
  expect(new SessionStore(archive).load()).toEqual(revised);
  expect(readdirSync(dir)).toEqual(['sessions.json']);
});

it('does not depend on or delete a pre-existing legacy staging path', () => {
  const oldStaging = archive + '.tmp';
  mkdirSync(oldStaging);
  writeFileSync(join(oldStaging, 'sentinel.txt'), 'leave this alone');
  const store = new SessionStore(archive);
  expect(store.load()).toEqual(original);
  store.save(revised);
  expect(new SessionStore(archive).load()).toEqual(revised);
  expect(readFileSync(join(oldStaging, 'sentinel.txt'), 'utf8')).toBe('leave this alone');
  expect(readdirSync(dir).sort()).toEqual(['sessions.json', 'sessions.json.tmp']);
});
