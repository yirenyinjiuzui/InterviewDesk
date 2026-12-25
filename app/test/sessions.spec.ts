import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { SessionStore } from '../electron/sessions';
import { InterviewLibraryStore } from '../electron/interviewLibrary';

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
  { workspace: '' },
  { workspace: 'archive' },
  { workspace: 2 },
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

it.each([
  { resumeText: 17 },
  { resumeName: { filename: 'cv.md' } },
  { jdText: ['Synthetic role'] },
  { jdName: false },
  { kbText: { text: 'Synthetic legacy CV' } },
  { kbName: 42 },
])('rejects invalid restored material fields before startup or save (%j)', (broken) => {
  const valid = {
    sessions: [{ id: 'A', name: 'Interview A', createdAt: 1, turns: [], resumeName: 'CV', resumeText: '虚构简历', jdName: 'JD', jdText: 'Synthetic role' },
      { id: 'B', name: 'Interview B', createdAt: 2, turns: [], kbName: 'legacy.md', kbText: 'Synthetic legacy CV' }],
    currentId: 'A',
  };
  const damaged = { ...valid, sessions: [{ ...valid.sessions[0], ...broken }, valid.sessions[1]] };
  const original = Buffer.from(JSON.stringify(damaged));
  writeFileSync(file, original);
  const store = new SessionStore(file);
  expect(() => store.load()).toThrow(/session history/i);
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file)).toEqual(original);

  writeFileSync(file, JSON.stringify(valid));
  expect(store.load()).toEqual(valid);
  expect(() => store.save(damaged as unknown as typeof valid)).toThrow(/session history/i);
  expect(new SessionStore(file).load()).toEqual(valid);
});


it('restores explicit interview/written and legacy absent or null workspace metadata', () => {
  const history = { sessions: [
    { id: 'A', name: 'Interview', createdAt: 1, turns: [], workspace: 'interview' },
    { id: 'B', name: 'Written', createdAt: 2, turns: [], workspace: 'written' },
    { id: 'C', name: 'Legacy', createdAt: 3, turns: [] },
    { id: 'D', name: 'Legacy null', createdAt: 4, turns: [], workspace: null },
  ], currentId: 'B' };
  writeFileSync(file, JSON.stringify(history));
  const store = new SessionStore(file);
  expect(store.load()).toEqual(history);
  store.save(store.load());
  expect(new SessionStore(file).load()).toEqual(history);
});

it('retains empty and absent material fields, including old nullable defaults', () => {
  const history = {
    sessions: [{ id: 'A', name: 'Legacy', createdAt: 1, turns: [], resumeName: null, resumeText: null, kbName: 'legacy.md', kbText: 'Synthetic legacy CV' },
      { id: 'B', name: 'Current', createdAt: 2, turns: [], resumeName: '', resumeText: '', jdName: '', jdText: '' }],
    currentId: 'A',
  };
  writeFileSync(file, JSON.stringify(history));
  const store = new SessionStore(file);
  expect(store.load()).toEqual(history);
  store.save(store.load());
  expect(new SessionStore(file).load()).toEqual(history);
});

it('restores default material only after a damaged resume in a backup is repaired', () => {
  const history = { sessions: [
    { id: 'A', name: 'Older session', createdAt: 1, turns: [], kbText: 'Synthetic older CV' },
    { id: 'B', name: 'Latest session', createdAt: 2, turns: [], resumeName: 'cv.md', resumeText: 'Synthetic current CV' },
  ], currentId: 'B' };
  const broken = { ...history, sessions: [history.sessions[0], { ...history.sessions[1], resumeText: 17 }] };
  const raw = Buffer.from(JSON.stringify(broken));
  writeFileSync(file, raw);
  const sessionStore = new SessionStore(file);
  expect(() => sessionStore.load()).toThrow(/session history/i);
  expect(readFileSync(file)).toEqual(raw);

  writeFileSync(file, JSON.stringify(history));
  const restored = sessionStore.load();
  const library = new InterviewLibraryStore(join(dir, 'library.sqlite'), restored.sessions);
  try {
    expect(library.get()).toMatchObject({ resumeName: 'cv.md', resumeText: 'Synthetic current CV', resumeSource: 'Latest session' });
  } finally {
    library.close();
  }
  sessionStore.save(restored);
  expect(new SessionStore(file).load()).toEqual(history);
});

it('restores a Windows UTF-8 BOM backup and keeps the original bytes until an explicit save', () => {
  const history = { sessions: [
    { id: 'A', name: '面试 A', createdAt: 1, turns: [], resumeText: '虚构简历' },
    { id: 'B', name: '面试 B', createdAt: 2, turns: [], jdText: 'Synthetic role' },
  ], currentId: 'B' };
  const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(history))]);
  writeFileSync(file, original);
  const store = new SessionStore(file);
  expect(store.load()).toEqual(history);
  expect(readFileSync(file)).toEqual(original);
  store.save(history);
  expect(new SessionStore(file).load()).toEqual(history);
});

it('does not overwrite a BOM backup changed externally after it was read', () => {
  const history = { sessions: [{ id: 'A', name: 'A', createdAt: 1, turns: [] }], currentId: 'A' };
  const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(history))]);
  writeFileSync(file, original);
  const store = new SessionStore(file);
  expect(store.load()).toEqual(history);
  const edited = Buffer.concat([original, Buffer.from('\n')]);
  writeFileSync(file, edited);
  expect(() => store.save(empty)).toThrow(/history changed/i);
  expect(readFileSync(file)).toEqual(edited);
});


it('distinguishes missing history from an existing empty backup in the renderer result', () => {
  const store = new SessionStore(file);
  expect(store.loadForRenderer()).toEqual({ ...empty, existingFile: false });
  const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(empty))]);
  writeFileSync(file, original);
  expect(store.loadForRenderer()).toEqual({ ...empty, existingFile: true });
  expect(readFileSync(file)).toEqual(original);
  expect(store.load()).toEqual(empty);
});

it.each([
  { turns: [null] },
  { turns: ['not a record'] },
  { segments: [null] },
  { segments: [17] },
  { segments: [{ id: 1, text: null, startTs: 0, endTs: 1 }] },
  { segments: [{ id: 1, text: 19, startTs: 0, endTs: 1 }] },
  { segments: [{ id: 1, text: 'Original', translation: ['Invalid saved translation'], startTs: 0, endTs: 1 }] },
  { segments: [{ id: 1, startTs: 0, endTs: 1 }] },
  { scripts: [null] },
  { scripts: { title: 'not a list' } },
])('preserves a history with malformed nested records (%j)', (broken) => {
  const good = { sessions: [{ id: 'A', name: 'Synthetic history', createdAt: 1, turns: [] }], currentId: 'A' };
  const damaged = { ...good, sessions: [{ ...good.sessions[0], ...broken }] };
  const raw = Buffer.from(JSON.stringify(damaged));
  writeFileSync(file, raw);
  const store = new SessionStore(file);
  expect(() => store.load()).toThrow(/session history/i);
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file)).toEqual(raw);
  writeFileSync(file, JSON.stringify(good));
  expect(store.load()).toEqual(good);
  expect(() => store.save(damaged as unknown as typeof good)).toThrow(/session history/i);
  expect(store.load()).toEqual(good);
});

it.each([
  [{ id: 'same', title: 'First', text: 'Fictional first' }, { id: 'same', title: 'Second', text: 'Fictional second' }],
  [{ title: 'Missing ID', text: 'Fictional script' }],
  [{ id: ' ', title: 'Blank ID', text: 'Fictional script' }],
  [{ id: 123, title: 'Numeric ID', text: 'Fictional script' }],
].map(scripts => ({ scripts })))('protects an interview archive whose pinned-script identity is ambiguous (%j)', ({ scripts }) => {
  const good = { sessions: [{ id: 'A', name: 'Synthetic A', createdAt: 1, turns: [],
    scripts: [{ id: 'valid', title: 'First', text: 'Fictional existing script' }] }], currentId: 'A' };
  const damaged = { ...good, sessions: [{ ...good.sessions[0], scripts }] };
  const raw = Buffer.from(JSON.stringify(damaged));
  writeFileSync(file, raw);
  const store = new SessionStore(file);
  expect(() => store.load()).toThrow(/session history/i);
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file)).toEqual(raw);
  const valid = Buffer.from(JSON.stringify(good));
  writeFileSync(file, valid);
  expect(store.load()).toEqual(good);
  expect(() => store.save(damaged as typeof good)).toThrow(/save refused/i);
  expect(readFileSync(file)).toEqual(valid);
});

it('does not apply interview pinned-script identity rules to existing written-session data', () => {
  const history = { sessions: [{ id: 'W', name: 'Synthetic written', createdAt: 1, workspace: 'written' as const,
    turns: [], scripts: [{ id: 'same', title: 'First', text: 'Fictional first' }, { id: 'same', title: 'Second', text: 'Fictional second' }] }], currentId: 'W' };
  writeFileSync(file, JSON.stringify(history));
  const store = new SessionStore(file);
  expect(store.load()).toEqual(history);
  store.save(history);
  expect(new SessionStore(file).load()).toEqual(history);
});

it.each([
  { personalInfo: 'not a record' },
  { personalInfo: [] },
  { personalInfo: { education: { confirmed: 123, pending: '' } } },
  { personalInfo: { skills: { confirmed: 'Python' } } },
  { personalInfo: { availability: { confirmed: '', pending: ['not text'] } } },
  { personalInfo: { responsibilities: 'not an entry' } },
])('preserves malformed saved personal preparation fields (%j)', (broken) => {
  const good = { sessions: [
    { id: 'A', name: 'Synthetic A', createdAt: 1, turns: [], personalInfo: { education: { confirmed: 'Synthetic degree', pending: '' } } },
    { id: 'B', name: 'Synthetic B', createdAt: 2, turns: [] },
  ], currentId: 'B' };
  const damaged = { ...good, sessions: [good.sessions[0], { ...good.sessions[1], ...broken }] };
  const raw = Buffer.from(JSON.stringify(damaged));
  writeFileSync(file, raw);
  const store = new SessionStore(file);
  expect(() => store.load()).toThrow(/session history/i);
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file)).toEqual(raw);
  writeFileSync(file, JSON.stringify(good));
  expect(store.load()).toEqual(good);
  expect(() => store.save(damaged as unknown as typeof good)).toThrow(/session history/i);
  store.save(good);
  expect(new SessionStore(file).load()).toEqual(good);
});

it('retains original transcript text with optional legacy metadata absent or null', () => {
  const good = { sessions: [
    { id: 'A', name: 'Legacy', createdAt: 1, turns: [], segments: [
      { id: 1, text: '虚构原文', endTs: null, translation: null },
      { id: 2, text: '', translation: '' },
    ] },
    { id: 'B', name: 'No transcript', createdAt: 2, turns: [], segments: null },
  ], currentId: 'A' };
  const raw = Buffer.from(JSON.stringify(good));
  writeFileSync(file, raw);
  const store = new SessionStore(file);
  expect(store.load()).toEqual(good);
  expect(readFileSync(file)).toEqual(raw);
  store.save(store.load());
  expect(new SessionStore(file).load()).toEqual(good);
});

it.each([
  { materialSources: 'invalid' }, { materialSources: [] },
  { materialSources: { resume: {sessionName: ['not text'], copiedAt: 1} } },
  { materialSources: { jd: {sessionName: 42, copiedAt: 1} } },
  { materialSources: { personalInfo: {sessionName: 'Synthetic', copiedAt: 'not a timestamp'} } },
  { materialSources: { jd: {sessionName: 'Synthetic', copiedAt: 1, edited: 'no'} } },
])('protects malformed saved material provenance (%j)', (broken) => {
  const good = { sessions: [{id:'A',name:'Synthetic A',createdAt:1,turns:[],materialSources:{
    resume:{sessionName:'Original materials',copiedAt:1},jd:{sessionName:'Original job',copiedAt:2,edited:true},
  }},{id:'B',name:'Synthetic B',createdAt:2,turns:[]}],currentId:'B' };
  const damaged = { ...good, sessions: [{ ...good.sessions[0], ...broken }, good.sessions[1]] };
  const raw = Buffer.from(JSON.stringify(damaged));
  writeFileSync(file, raw);
  const store=new SessionStore(file);
  expect(() => store.load()).toThrow(/session history/i);
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file)).toEqual(raw);
  writeFileSync(file,JSON.stringify(good));
  expect(store.load()).toEqual(good);
  expect(() => store.save(damaged as unknown as typeof good)).toThrow(/session history/i);
  store.save(good);
  expect(new SessionStore(file).load()).toEqual(good);
});

it('preserves absent, null, empty and valid legacy material provenance', () => {
  const good={sessions:[
    {id:'A',name:'Absent',createdAt:1,turns:[]},
    {id:'B',name:'Null',createdAt:2,turns:[],materialSources:null},
    {id:'C',name:'Empty',createdAt:3,turns:[],materialSources:{}},
    {id:'D',name:'Valid',createdAt:4,turns:[],materialSources:{jd:{sessionName:'Fictional',copiedAt:1}}},
  ],currentId:'D'};
  writeFileSync(file, JSON.stringify(good));
  const store=new SessionStore(file);
  expect(store.load()).toEqual(good);
  store.save(store.load());
  expect(new SessionStore(file).load()).toEqual(good);
});

it('round trips local manual review notes per session and refuses malformed backup notes', () => {
  const store = new SessionStore(file);
  const history = { sessions: [
    { id: 'A', name: 'Synthetic A', createdAt: 1, turns: [], reviewNote: '复盘 A\nNext: practise explanations' },
    { id: 'B', name: 'Synthetic B', createdAt: 2, turns: [], reviewNote: '复盘 B' },
    { id: 'C', name: 'Legacy C', createdAt: 3, turns: [] },
  ], currentId: 'A' };
  store.save(history);
  expect(new SessionStore(file).load()).toEqual(history);
  const damaged = { ...history, sessions: [{ ...history.sessions[0], reviewNote: { text: 'legacy?' } }, ...history.sessions.slice(1)] };
  expect(() => store.save(damaged as never)).toThrow(/session history/i);
  expect(new SessionStore(file).load()).toEqual(history);
  const bytes = Buffer.from(JSON.stringify(damaged));
  writeFileSync(file, bytes);
  expect(() => store.load()).toThrow(/session history/i);
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file)).toEqual(bytes);
});

it.each([
  ['duplicate sessions', '{"sessions":[{"id":"A","name":"Fictional A","createdAt":1,"turns":[]}],"sessions":[{"id":"B","name":"Fictional B","createdAt":2,"turns":[]}],"currentId":"B"}'],
  ['duplicate saved note', '{"sessions":[{"id":"A","name":"Fictional A","createdAt":1,"turns":[],"reviewNote":"first synthetic note","reviewNote":"second synthetic note"}],"currentId":"A"}'],
  ['escaped duplicate material key', String.raw`{"sessions":[{"id":"A","name":"Fictional A","createdAt":1,"turns":[],"jdText":"first synthetic JD","jd\u0054ext":"second synthetic JD"}],"currentId":"A"}`],
  ['duplicate in nested provenance', '{"sessions":[{"id":"A","name":"Fictional A","createdAt":1,"turns":[],"materialSources":{"resume":{"sessionName":"Fictional original","sessionName":"Fictional duplicate","copiedAt":1}}}],"currentId":"A"}'],
  ['duplicate transcript text', '{"sessions":[{"id":"A","name":"Fictional A","createdAt":1,"turns":[],"segments":[{"text":"first synthetic segment","text":"second synthetic segment"}]}],"currentId":"A"}'],
] as const)('refuses an ambiguous JSON backup instead of discarding an earlier value (%s)', (_name, raw) => {
  writeFileSync(file, raw);
  const store = new SessionStore(file);
  // An otherwise valid JSON.parse result would silently contain just the last occurrence.
  expect(() => store.loadForRenderer()).toThrow(/session history/i);
  expect(() => store.save(empty)).toThrow();
  expect(readFileSync(file, 'utf8')).toBe(raw);
});

it('accepts repeated property names in separate objects and JSON-looking material text', () => {
  const h = { sessions: [
    { id: 'A', name: 'Fictional A', createdAt: 1, turns: [], reviewNote: '{"note":"one","note":"two"} \\ "text": { [ ] }',
      segments: [{ id: 1, startTs: 1, endTs: 2, text: 'a { "foo": 1 }' }, { id: 2, startTs: 2, endTs: 3, text: 'b \\ "foo": 2' }] },
    { id: 'B', name: 'Fictional B', createdAt: 2, turns: [], reviewNote: 'same property names in a separate object' },
  ], currentId: 'A' };
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(h, null, 2).replace(/\n/g, '\r\n'))]);
  writeFileSync(file, bytes);
  const store = new SessionStore(file);
  expect(store.load()).toEqual(h);
  store.save(h);
  expect(new SessionStore(file).load()).toEqual(h);
});
