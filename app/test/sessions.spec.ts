import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { SessionStore } from '../electron/sessions';

let dir: string;
let file: string;
const empty = { sessions: [], currentId: null };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mc-history-')); file = join(dir, 'sessions.json'); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it.each(['{"sessions":[', '{"other":[]}', '{"sessions":[null]}', '{"sessions":[{"id":"","turns":[]}]}', '{"sessions":[{"id":"  ","turns":[]}]}'])('preserves unreadable history and rejects saves (%s)', (raw) => {
  writeFileSync(file, raw);
  const store = new SessionStore(file);
  expect(() => store.load()).toThrow();
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file, 'utf8')).toBe(raw);
  writeFileSync(file, JSON.stringify(empty));
  expect(store.load()).toEqual(empty);
  expect(() => store.save(empty)).not.toThrow();
});

it('treats an inaccessible file as a failed restore', () => {
  mkdirSync(file);
  const store = new SessionStore(file);
  expect(() => store.load()).toThrow();
  expect(() => store.save(empty)).toThrow();
});

it('initializes missing history and round trips legacy session data', () => {
  const store = new SessionStore(file);
  expect(store.load()).toEqual(empty);
  const history = { sessions: [{ id: 'A', name: 'A', createdAt: 1, turns: [], kbText: 'synthetic', jdText: 'Role A' }], currentId: 'A' };
  store.save(history);
  expect(new SessionStore(file).load()).toEqual(history);
});

it('does not overwrite history changed by another instance after loading', () => {
  const original = { sessions: [{ id: 'A', name: 'A', createdAt: 1, turns: [] }], currentId: 'A' };
  const newer = { sessions: [{ id: 'B', name: 'B', createdAt: 2, turns: [] }], currentId: 'B' };
  const first = new SessionStore(file);
  first.save(original);
  const second = new SessionStore(file);
  expect(second.load()).toEqual(original);
  second.save(newer);
  const saved = readFileSync(file);
  expect(() => first.save(empty)).toThrow();
  expect(readFileSync(file)).toEqual(saved);
  expect(() => first.save(original)).toThrow();
  expect(first.load()).toEqual(newer);
  expect(() => first.save(newer)).not.toThrow();
});

it('does not overwrite corrupted, deleted or newly created history after a successful load', () => {
  const store = new SessionStore(file);
  store.save(empty);
  writeFileSync(file, '{"sessions":[');
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file, 'utf8')).toBe('{"sessions":[');
  writeFileSync(file, JSON.stringify(empty));
  store.load();
  rmSync(file);
  expect(() => store.save(empty)).toThrow();
  const missing = new SessionStore(file);
  expect(missing.load()).toEqual(empty);
  writeFileSync(file, JSON.stringify(empty));
  expect(() => missing.save(empty)).toThrow();
  expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(empty));
});

it('preserves a restored backup containing two distinct interviews with the same ID', () => {
  // A manually consolidated backup can contain two records that appear distinct
  // but the renderer edits/deletes sessions by ID, not by name or array index.
  const duplicate = {
    sessions: [
      { id: 'same-id', name: 'Interview A', createdAt: 1, turns: [], jdText: 'Synthetic role A' },
      { id: 'same-id', name: 'Interview B', createdAt: 2, turns: [], jdText: 'Synthetic role B' },
    ],
    currentId: 'same-id',
  };
  const raw = JSON.stringify(duplicate);
  writeFileSync(file, raw);
  const store = new SessionStore(file);
  expect(() => store.load()).toThrow(/session history/i);
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file, 'utf8')).toBe(raw);

  // Correcting only the colliding identifier allows the entire history to recover.
  duplicate.sessions[1].id = 'other-id';
  writeFileSync(file, JSON.stringify(duplicate));
  expect(store.load()).toEqual(duplicate);
  expect(() => store.save(duplicate)).not.toThrow();
});

it('does not replace valid history with an ambiguous duplicate-ID save', () => {
  const store = new SessionStore(file);
  const original = { sessions: [{ id: 'A', name: 'Interview A', createdAt: 1, turns: [] }], currentId: 'A' };
  store.save(original);
  const saved = readFileSync(file);
  const duplicate = { ...original, sessions: [...original.sessions, { ...original.sessions[0], name: 'Interview B' }] };
  expect(() => store.save(duplicate)).toThrow(/session history/i);
  expect(readFileSync(file)).toEqual(saved);
  expect(store.load()).toEqual(original);
});

it('preserves a restored history containing malformed UTF-8 instead of replacing unreadable text', () => {
  const valid = { sessions: [{ id: 'A', name: 'Synthetic interview', createdAt: 1, turns: [], jdText: '角色 � 数据' }], currentId: 'A' };
  const raw = Buffer.concat([
    Buffer.from('{"sessions":[{"id":"A","name":"Synthetic interview","createdAt":1,"turns":[],"jdText":"'),
    Buffer.from([0xe4, 0xb8]), // truncated three-byte code point inside otherwise parseable JSON
    Buffer.from('"}],"currentId":"A"}'),
  ]);
  writeFileSync(file, raw);
  const store = new SessionStore(file);
  expect(() => store.load()).toThrow(/session history/i);
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file)).toEqual(raw);

  // A replacement character deliberately present in valid UTF-8 remains valid.
  writeFileSync(file, JSON.stringify(valid));
  expect(store.load()).toEqual(valid);
  store.save(valid);
  expect(new SessionStore(file).load()).toEqual(valid);
});

it.each([
  { name: { broken: 'Synthetic title' } },
  { name: null },
  { createdAt: 'not-a-timestamp' },
  { createdAt: null },
])('protects the history if required session display metadata is invalid (%j)', (broken) => {
  const valid = {
    sessions: [{ id: 'A', name: '面试 A', createdAt: 0, turns: [], kbText: 'Synthetic legacy material' }],
    currentId: 'A',
  };
  const damaged = { ...valid, sessions: [{ ...valid.sessions[0], ...broken }] };
  const raw = Buffer.from(JSON.stringify(damaged));
  writeFileSync(file, raw);
  const store = new SessionStore(file);
  expect(() => store.load()).toThrow(/session history/i);
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file)).toEqual(raw);
  writeFileSync(file, JSON.stringify(valid));
  expect(store.load()).toEqual(valid);
  expect(() => store.save(damaged as unknown as typeof valid)).toThrow(/session history/i);
  expect(new SessionStore(file).load()).toEqual(valid);
});
