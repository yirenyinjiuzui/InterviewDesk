import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { IPC, type LlmAskPayload, type LlmEvent } from '../shared/protocol';

const fixture = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, payload: LlmAskPayload) => void>(),
  send: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: false, setName: vi.fn(), requestSingleInstanceLock: () => true, whenReady: () => Promise.resolve(),
    getAppPath: () => '.', getPath: () => '/unused-fixture', getLocale: () => 'en', setPath: vi.fn(), on: vi.fn(),
  },
  BrowserWindow: class {
    webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn(), send: fixture.send };
    setAlwaysOnTop = vi.fn();
    setContentProtection = vi.fn();
    on = vi.fn();
    loadFile = vi.fn();
    loadURL = vi.fn();
  },
  ipcMain: { on: (channel: string, cb: (event: unknown, payload: LlmAskPayload) => void) => fixture.handlers.set(channel, cb), handle: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => true },
  globalShortcut: { register: vi.fn(), unregisterAll: vi.fn() },
  session: { defaultSession: { setDisplayMediaRequestHandler: vi.fn() } },
}));
vi.mock('../electron/settings', () => ({
  SettingsStore: class {
    data = { onboarding: { completed: true }, ui: { workspace: 'written' }, llm: { answerLang: 'chinese', model: 'fake-local-model', baseUrl: 'https://fiction.invalid' } };
    getLlmApiKey() { return 'fake-never-sent'; }
  },
}));
vi.mock('../electron/interviewLibrary', () => ({ InterviewLibraryStore: class { get() { return { questions: [] }; } } }));
vi.mock('../electron/sessions', () => ({ SessionStore: class { load() { return { sessions: [] }; } } }));
vi.mock('../electron/knowledge', () => ({ KnowledgeStore: class {} }));
vi.mock('../electron/tray', () => ({ AppTray: class { exists = true; } }));
vi.mock('../electron/mouseShortcuts', () => ({ MouseShortcuts: class { configure() {} } }));


beforeAll(async () => {
  await import('../electron/main');
  expect(fixture.handlers.has(IPC.llmAsk)).toBe(true);
}, 60_000);
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

const encoder = new TextEncoder();
const frame = (text: string) => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n';

function response(text: string, completed = false) {
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(frame(text) + (completed ? 'data: [DONE]' : '')));
      controller.close();
    },
  }));
}
const ask = (id: string, mode: LlmAskPayload['mode'] = 'free', answerLang: LlmAskPayload['answerLang'] = 'chinese') =>
  fixture.handlers.get(IPC.llmAsk)!({}, { requestId: id, mode, freeQuestion: 'Fictitious prompt', recentTranscript: [], answerLang });
const events = (id: string): LlmEvent[] => fixture.send.mock.calls
  .filter(([channel, ev]) => channel === IPC.llmEvent && ev.requestId === id).map(([, ev]) => ev);

it('emits interruption, not done, and never launches translation repair for an interrupted primary answer', async () => {
  const fetch = vi.fn(async () => response('I would start by'));
  vi.stubGlobal('fetch', fetch);
  ask('primary', 'free', 'english');
  await vi.waitFor(() => expect(events('primary').at(-1)).toMatchObject({
    kind: 'error', incomplete: true, partialText: 'I would start by', message: expect.stringContaining('回答中断'),
  }));
  expect(events('primary').map((ev) => ev.kind)).toEqual(['model', 'delta', 'error']);
  expect(fetch).toHaveBeenCalledOnce();
});

it('signals interruption in continuous mode when a broken answer frame precedes DONE', async () => {
  const body = frame('我会先') + 'data: {"choices":[{"delta":{"content":"检查日志。"}}\n\ndata: [DONE]\n\n';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body)));
  fixture.handlers.get(IPC.llmAsk)!({}, {
    requestId: 'broken', mode: 'continuous', question: 'How would you start?', recentTranscript: [], answerLang: 'chinese',
  });
  await vi.waitFor(() => expect(events('broken').at(-1)).toMatchObject({
    kind: 'error', incomplete: true, partialText: '我会先',
  }));
  expect(events('broken').some((ev) => ev.kind === 'done')).toBe(false);
});

it('keeps the primary text when English succeeds but repair translation itself interrupts', async () => {
  const original = 'I would start by checking the mocked inputs.';
  const fetch = vi.fn()
    .mockResolvedValueOnce(response(original, true))
    .mockResolvedValueOnce(response('半条译文'));
  vi.stubGlobal('fetch', fetch);
  ask('repair', 'free', 'english');
  await vi.waitFor(() => expect(events('repair').at(-1)).toMatchObject({ kind: 'error', incomplete: true, partialText: original }));
  expect(events('repair').some((ev) => ev.kind === 'done')).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('keeps explicit cancellation and late old data separate from a successful new translation', async () => {
  let old!: ReadableStreamDefaultController<Uint8Array>;
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ start(controller) { old = controller; } })))
    .mockResolvedValueOnce(response('正常译文', true));
  vi.stubGlobal('fetch', fetch);
  ask('old');
  old.enqueue(encoder.encode(frame('Old partial')));
  await vi.waitFor(() => expect(events('old').at(-1)?.kind).toBe('delta'));
  const cancel = fixture.handlers.get(IPC.llmCancel) as unknown as (e: unknown, payload: string) => void;
  cancel({}, 'old');
  ask('new', 'translate');
  old.enqueue(encoder.encode(frame('Old late')));
  old.close();
  await vi.waitFor(() => expect(events('new').at(-1)).toMatchObject({ kind: 'done', text: '正常译文' }));
  expect(events('old').map((ev) => ev.kind)).toEqual(['model', 'delta', 'cancelled']);
});

it('still completes the ordinary bilingual repair path when both streams finish', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(response('I checked all mocked inputs.', true))
    .mockResolvedValueOnce(response('我检查了所有虚构输入。', true));
  vi.stubGlobal('fetch', fetch);
  ask('bilingual', 'free', 'english');
  await vi.waitFor(() => expect(events('bilingual').at(-1)).toMatchObject({
    kind: 'done', text: expect.stringContaining('我检查了所有虚构输入。'),
  }));
  expect(fetch).toHaveBeenCalledTimes(2);
});
