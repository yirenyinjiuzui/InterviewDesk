import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { IPC, type LlmAskPayload } from '../shared/protocol';
import { bankMaterialKey } from '../shared/interviewBank';

const fixture = vi.hoisted(() => ({
  question: '',
  handlers: new Map<string, (event: unknown, payload: LlmAskPayload) => void>(),
  send: vi.fn(),
  generate: vi.fn(async () => ({ text: '新的模拟回答。' })),
  judge: vi.fn(async () => '{"match":1}'),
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
    data = { onboarding: { completed: true }, ui: { workspace: 'written' }, llm: { answerLang: 'chinese', model: 'fake-local-model' } };
    getLlmApiKey() { return 'fake-never-sent'; }
  },
}));
vi.mock('../electron/interviewLibrary', () => ({
  InterviewLibraryStore: class {
    get() {
      const question = fixture.question;
      return {
        questions: [question],
        answers: { [question]: { english: 'Saved sample response.', chinese: '保存的模拟答案。', materialKey: bankMaterialKey() } },
      };
    }
  },
}));
vi.mock('../electron/sessions', () => ({ SessionStore: class { load() { return { sessions: [] }; } } }));
vi.mock('../electron/knowledge', () => ({ KnowledgeStore: class {} }));
vi.mock('../electron/tray', () => ({ AppTray: class { exists = true; } }));
vi.mock('../electron/mouseShortcuts', () => ({ MouseShortcuts: class { configure() {} } }));
vi.mock('../electron/llm/adapter', () => ({ chatStream: fixture.generate, chatOnce: vi.fn() }));
vi.mock('../electron/llm/translate', async (original) => ({
  ...await original<typeof import('../electron/llm/translate')>(), interviewChat: fixture.judge,
}));

beforeAll(async () => {
  await import('../electron/main');
  expect(fixture.handlers.has(IPC.llmAsk)).toBe(true);
}, 60_000);
beforeEach(() => vi.clearAllMocks());

const ask = (query: string, mode: LlmAskPayload['mode']) =>
  fixture.handlers.get(IPC.llmAsk)!({}, { requestId: 'mock-interview', mode, question: query, recentTranscript: [] });
const expected = (text: string, bankQuestion?: string) => ({
  requestId: 'mock-interview', kind: 'done', text, ...(bankQuestion ? { bankQuestion } : {}),
});

it.each([['=', '!=', 'segment'], ['!=', '=', 'continuous']] as const)(
  'routes %s to normal answering even though the bank has %s (%s)', async (asked, saved, mode) => {
    fixture.question = `Which SQL rows satisfy a ${saved} b?`;
    ask(`Which SQL rows satisfy a ${asked} b?`, mode);
    await vi.waitFor(() => expect(fixture.send).toHaveBeenCalledWith(IPC.llmEvent, expected('新的模拟回答。')));
    expect(fixture.generate).toHaveBeenCalledOnce();
    expect(fixture.judge).not.toHaveBeenCalled();
    expect(fixture.send.mock.calls.map(([, event]) => event.bankQuestion)).toEqual([undefined, undefined]);
  },
);

it('routes spaced logical negation to fresh generation in continuous mode', async () => {
  fixture.question = 'What does if (ready) do?';
  ask('What does if (! ready) do?', 'continuous');
  await vi.waitFor(() => expect(fixture.generate).toHaveBeenCalledOnce());
  expect(fixture.judge).not.toHaveBeenCalled();
  expect(fixture.send).toHaveBeenCalledWith(IPC.llmEvent, expected('新的模拟回答。'));
});

it('still emits a saved answer from the real handler when the operator matches', () => {
  fixture.question = 'Which SQL rows satisfy a != b?';
  ask('Which SQL rows satisfy a ！＝ b?', 'segment');
  expect(fixture.send).toHaveBeenCalledWith(IPC.llmEvent, expected('保存的模拟答案。', fixture.question));
  expect(fixture.generate).not.toHaveBeenCalled();
  expect(fixture.judge).not.toHaveBeenCalled();
});
