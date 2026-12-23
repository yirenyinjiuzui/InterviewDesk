import { expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { InterviewLibraryStore } from '../electron/interviewLibrary';

const fixture = vi.hoisted(() => ({
  dir: '', quit: vi.fn(), showErrorBox: vi.fn(), handle: vi.fn(), onIpc: vi.fn(),
  window: vi.fn(),
}));
vi.mock('electron', () => ({
  app: {
    isPackaged: false, setName: vi.fn(), requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), getAppPath: () => '.', getPath: () => fixture.dir,
    getLocale: () => 'en', setPath: vi.fn(), on: vi.fn(), quit: fixture.quit,
  },
  dialog: { showErrorBox: fixture.showErrorBox },
  BrowserWindow: class {
    constructor() { fixture.window(); }
    webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn(), send: vi.fn() };
    setAlwaysOnTop = vi.fn(); setContentProtection = vi.fn();
    on = vi.fn(); loadFile = vi.fn(); loadURL = vi.fn();
  },
  ipcMain: { handle: fixture.handle, on: fixture.onIpc },
  safeStorage: { isEncryptionAvailable: () => true },
  globalShortcut: { register: vi.fn(), unregisterAll: vi.fn() },
  session: { defaultSession: { setDisplayMediaRequestHandler: vi.fn() } },
}));
vi.mock('../electron/settings', () => ({
  SettingsStore: class {
    data = { onboarding: { completed: true }, ui: { workspace: 'written' }, llm: { answerLang: 'chinese', model: 'fictional' } };
    getLlmApiKey() { return ''; }
  },
}));
vi.mock('../electron/knowledge', () => ({ KnowledgeStore: class {} }));
vi.mock('../electron/tray', () => ({ AppTray: class { exists = true; } }));
vi.mock('../electron/mouseShortcuts', () => ({ MouseShortcuts: class { configure() {} } }));

it.each(['missing profile','invalid stored text'] as const)('reports %s and quits before creating a window or enabling IPC', async (kind) => {
  vi.resetModules(); vi.clearAllMocks();
  fixture.dir = mkdtempSync(join(tmpdir(), 'mc-library-startup-'));
  const file = join(fixture.dir, 'interview-library.sqlite');
  const library = new InterviewLibraryStore(file);
  const question = 'Fictional question?';
  library.save({ questions: [question], answers: { [question]: { english: 'Answer A', chinese: '虚构甲', materialKey: 'A' } } });
  library.save({ questions: [question], answers: { [question]: { english: 'Answer B', chinese: '虚构乙', materialKey: 'B' } } });
  library.close();
  const db = new DatabaseSync(file);
  if (kind === 'missing profile') db.exec('DELETE FROM profile');
  else db.prepare('UPDATE questions SET english=?').run(Buffer.from('Fictional binary answer'));
  db.close();
  const before = readFileSync(file);
  try {
    await import('../electron/main');
    await vi.waitFor(() => expect(fixture.quit).toHaveBeenCalledOnce());
    expect(fixture.showErrorBox).toHaveBeenCalledWith('MeetingCopilot',
      expect.stringContaining(kind === 'missing profile' ? 'Missing library profile' : 'Invalid stored text'));
    expect(fixture.showErrorBox.mock.calls[0][1]).toContain(file);
    expect(fixture.showErrorBox.mock.calls[0][1]).toContain('Back up');
    expect(fixture.handle).not.toHaveBeenCalled();
    expect(fixture.onIpc).not.toHaveBeenCalled();
    expect(fixture.window).not.toHaveBeenCalled();
    expect(readFileSync(file)).toEqual(before);
  } finally { rmSync(fixture.dir, { recursive: true, force: true }); }
}, 60_000);
