// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { SessionStore } from '../electron/sessions';
import { SettingsStore, plainCipher } from '../electron/settings';
import type { TrayRendererCommand } from '../shared/trayMenu';
import type { SessionsFile, InterviewLibraryUpdate } from '../shared/protocol';
import { DatabaseSync } from 'node:sqlite';
import { InterviewLibraryStore } from '../electron/interviewLibrary';

it('preserves the existing JD copy provenance when importing a resume from two same-name sources', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-resume-source-'));
  const file = join(dir, 'sessions.json');
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  const source = { id: 'source', name: '虚构旧面试', createdAt: 1, turns: [], segments: [], resumeName: 'CV.txt', resumeText: 'Fictional source resume' };
  const other = { ...source, id: 'other', resumeText: 'Fictional wrong resume' };
  const jdSource = { sessionName: 'Fictional archived job source', copiedAt: 12, edited: true };
  const target = { id: 'target', name: '虚构当前面试', createdAt: 2, turns: [], jdName: 'Role', jdText: 'Fictional current JD', materialSources: { jd: jdSource } };
  const library = { resumeName: '', resumeText: '', resumeSource: '', questions: [] };
  store.save({ sessions: [other,source, target], currentId: 'target' });
  const subscribe = () => () => undefined;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => library, saveLibrary: async () => library,
    saveSessions: async (data: SessionsFile) => store.save(data),
    onAsrEvent: subscribe, onCaptureTrace: subscribe, onLlmEvent: subscribe, onShotHotkey: subscribe,
    onTrayCommand: subscribe, asrReplay: async () => ({}), prewarm: vi.fn(),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const click = async (label: RegExp) => {
    const button = [...container.querySelectorAll('button')].find(el => label.test(el.textContent ?? ''));
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(<App />));
    await click(/^面试资料$|^Materials$/);
    const select = container.querySelector<HTMLSelectElement>('.material-dialog select.session-select')!;
    await act(async () => { select.value = 'source'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await click(/保存并用于本场|Save and use for this session/i);
    const read = () => new SessionStore(file).load();
    const applied = read().sessions.find(row => row.id === 'target')!;
    expect(applied).toMatchObject({resumeText: source.resumeText,jdText: target.jdText});
    expect(applied.materialSources?.jd).toEqual(jdSource);
    expect(read().sessions.find(row => row.id === 'other')).toEqual(other);
    expect(applied.materialSources?.resume?.sessionName).toBe(source.name);
    expect(read().sessions.find(row => row.id === 'source')).toEqual(source);
    await click(/^面试资料$|^Materials$/);
    await click(/保存并用于本场|Save and use for this session/i);
    expect(read().sessions.find(row => row.id === 'target')?.materialSources?.resume).toEqual(applied.materialSources?.resume);
    expect(read().sessions.find(row => row.id === 'target')?.materialSources?.jd).toEqual(jdSource);
    const setJD = async (text: string) => {
      const field = container.querySelector<HTMLTextAreaElement>('textarea[data-library="jd"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await click(/^面试资料$|^Materials$/);
    await setJD('Fictional revised role description');
    await click(/保存并用于本场|Save and use for this session/i);
    const edited = read().sessions.find(row => row.id === 'target')!;
    expect(edited.jdText).toBe('Fictional revised role description');
    expect(edited.materialSources?.jd?.sessionName).toMatch(/手动编辑|Manual entry/);
    expect(edited.materialSources?.jd?.copiedAt).toBeGreaterThan(jdSource.copiedAt);
    await click(/^面试资料$|^Materials$/);
    await setJD('');
    await click(/保存并用于本场|Save and use for this session/i);
    const cleared = read().sessions.find(row => row.id === 'target')!;
    expect(cleared.jdText).toBe('');
    expect(cleared.materialSources?.jd).toBeUndefined();
    expect(read().sessions.filter(row => row.id !== 'target')).toEqual([other,source]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    if (showModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', showModal);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    vi.unstubAllGlobals();
    rmSync(dir,{recursive:true,force:true});
  }
});

// One-shot persistence failure: a later background save can succeed, so the
// archive must not have seen a draft the failed explicit save never committed.
it.each([false, true])('does not auto-persist rejected materials (session rename pending: %s)', async (pendingRename) => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-material-failure-'));
  const file = join(dir, 'sessions.json');
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  const target = { id: 'target', name: '虚构同名面试', createdAt: 2, turns: [], segments: [],
    jdName: 'old.txt', jdText: 'Fictional original', materialSources: { jd: { sessionName: 'Fictional source', copiedAt: 1 } } };
  const other = { ...target, id: 'other', createdAt: 1, jdText: 'Fictional different session' };
  store.save({ sessions: [target, other], currentId: target.id });
  const original = readFileSync(file);
  const library = { resumeName: '', resumeText: '', resumeSource: '', questions: [] };
  const subscribe = () => () => undefined;
  const saveSessions = vi.fn(async (data: SessionsFile) => store.save(data)).mockRejectedValueOnce(new Error('Fictional session save failure'));
  const saveLibrary = vi.fn(async () => library);
  const prewarm = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => library, saveLibrary, saveSessions,
    onAsrEvent: subscribe, onCaptureTrace: subscribe, onLlmEvent: subscribe, onShotHotkey: subscribe,
    onTrayCommand: subscribe, asrReplay: async () => ({}), prewarm,
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const click = async (label: RegExp) => {
    const button = [...container.querySelectorAll('button')].find(el => label.test(el.textContent ?? ''));
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(<App />));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    if (pendingRename) {
      const menu = container.querySelector<HTMLDetailsElement>('.pane-answer .session-more')!;
      await act(async () => { menu.open = true; });
      await click(/^重命名会话$|^Rename session$/);
      const rename = container.querySelector<HTMLInputElement>('.session-bar input.session-select')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(rename, 'Fictional renamed session');
        rename.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => { rename.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
      expect(container.querySelector('.session-bar option[value="target"]')?.textContent).toBe('Fictional renamed session');
    }
    await click(/^面试资料$|^Materials$/);
    const field = container.querySelector<HTMLTextAreaElement>('textarea[data-library="jd"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Fictional uncommitted revision');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    prewarm.mockClear();
    await click(/保存并用于本场|Save and use for this session/i);
    expect(container.textContent).toContain('Fictional session save failure');
    expect(field.value).toBe('Fictional uncommitted revision');
    expect(readFileSync(file)).toEqual(original);
    expect(saveLibrary).not.toHaveBeenCalled();
    expect(prewarm).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    const unchangedMaterial = new SessionStore(file).load().sessions.find(s => s.id === 'target')!;
    expect(unchangedMaterial.jdText).toBe(target.jdText);
    expect(unchangedMaterial.materialSources).toEqual(target.materialSources);
    expect(unchangedMaterial.name).toBe(pendingRename ? 'Fictional renamed session' : target.name);
    if (!pendingRename) expect(readFileSync(file)).toEqual(original);
    expect(saveSessions).toHaveBeenCalledTimes(pendingRename ? 2 : 1);
    await click(/保存并用于本场|Save and use for this session/i);
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    const saved = new SessionStore(file).load();
    expect(saved.currentId).toBe(target.id);
    expect(saved.sessions.find(s => s.id === 'target')?.jdText).toBe('Fictional uncommitted revision');
    expect(saved.sessions.find(s => s.id === 'other')).toEqual(other);
    expect(saveLibrary).toHaveBeenCalledTimes(1);
    expect(prewarm).toHaveBeenCalledTimes(1);
    expect(saveSessions).toHaveBeenCalledTimes(pendingRename ? 3 : 2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    container.remove();
    if (showModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', showModal);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    vi.unstubAllGlobals();
    rmSync(dir,{recursive:true,force:true});
  }
});

// Close while a save is unresolved risks losing the only editable draft on
// failure; reopening earlier also lets a late success close the new dialog.
it.each([
  ['session', 'button'], ['session', 'cancel'], ['library', 'button'], ['library', 'cancel'],
  ['session', 'new-session'], ['session', 'open-settings'], ['session', 'open-health'], ['session', 'open-help'],
  ['library', 'new-session'], ['library', 'open-settings'], ['library', 'open-health'], ['library', 'open-help'],
] as const)('retains the materials draft if %s save is pending and %s closes', async (stage, closeWith) => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-material-close-pending-'));
  const file = join(dir, 'sessions.json');
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  const target = { id: 'target', name: '虚构面试 A', createdAt: 2, turns: [], segments: [], jdText: 'Fictional original A' };
  const other = { ...target, id: 'other', name: '虚构面试 B', jdText: 'Fictional original B' };
  store.save({ sessions: [target, other], currentId: target.id });
  const library = { resumeName: '', resumeText: '', resumeSource: '', questions: [] };
  let rejectPending!: (reason: Error) => void;
  const pending = new Promise<never>((_, reject) => { rejectPending = reject; });
  const saveSessions = vi.fn(async (data: SessionsFile) => store.save(data));
  const saveLibrary = vi.fn(async () => library);
  if (stage === 'session') saveSessions.mockImplementationOnce(() => pending);
  else saveLibrary.mockImplementationOnce(() => pending);
  const subscribe = () => () => undefined;
  let trayCommand: (payload: { command: TrayRendererCommand }) => void = () => undefined;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => library, saveSessions, saveLibrary,
    onAsrEvent: subscribe, onCaptureTrace: subscribe, onLlmEvent: subscribe, onShotHotkey: subscribe,
    onTrayCommand: (cb: typeof trayCommand) => { trayCommand = cb; return () => undefined; }, getAppInfo: async () => null, asrReplay: async () => ({}), prewarm: vi.fn(),
  });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const dialog = () => container.querySelector<HTMLDialogElement>('.material-dialog');
  const button = (label: RegExp, scope: ParentNode = container) => {
    const found = [...scope.querySelectorAll('button')].find(b => label.test(b.textContent ?? ''));
    expect(found).toBeDefined();
    return found!;
  };
  const read = () => new SessionStore(file).load();
  try {
    await act(async () => root.render(<App />));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => button(/^面试资料$|^Materials$/).click());
    const field = dialog()!.querySelector<HTMLTextAreaElement>('textarea[data-library="jd"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Fictional pending revision');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button(/保存并用于本场|Save and use for this session/, dialog()!).click());
    expect(saveSessions).toHaveBeenCalledTimes(1);
    expect(saveLibrary).toHaveBeenCalledTimes(stage === 'library' ? 1 : 0);
    if (closeWith === 'button') {
      await act(async () => button(/^关闭$|^Close$/, dialog()!).click());
    } else if (closeWith === 'cancel') {
      const cancel = new Event('cancel', { cancelable: true });
      await act(async () => { dialog()!.dispatchEvent(cancel); });
      expect(cancel.defaultPrevented).toBe(true);
    } else {
      await act(async () => trayCommand({ command: closeWith }));
    }
    expect(dialog()).not.toBeNull();
    expect(container.querySelector<HTMLSelectElement>('.session-bar select')?.value).toBe('target');
    expect(container.querySelectorAll('.session-bar select option')).toHaveLength(2);
    expect(button(/^关闭$|^Close$/, dialog()!).disabled).toBe(true);
    expect(field.value).toBe('Fictional pending revision');
    await act(async () => rejectPending(new Error('Fictional delayed write failure')));
    expect(dialog()!.textContent).toContain('Fictional delayed write failure');
    expect(field.value).toBe('Fictional pending revision');
    expect(button(/^关闭$|^Close$/, dialog()!).disabled).toBe(false);
    expect(read().sessions.find(s => s.id === target.id)?.jdText)
      .toBe(stage === 'session' ? target.jdText : 'Fictional pending revision');
    expect(read().sessions.find(s => s.id === other.id)).toEqual(other);
    await act(async () => button(/保存并用于本场|Save and use for this session/, dialog()!).click());
    expect(dialog()).toBeNull();
    expect(read().sessions.find(s => s.id === target.id)?.jdText).toBe('Fictional pending revision');
    expect(read().sessions.find(s => s.id === other.id)).toEqual(other);
    await act(async () => button(/^面试资料$|^Materials$/).click());
    expect(dialog()!.querySelector<HTMLTextAreaElement>('textarea[data-library="jd"]')!.value).toBe('Fictional pending revision');
    await act(async () => button(/^关闭$|^Close$/, dialog()!).click());
    expect(dialog()).toBeNull();
    // The lock must be released: the tray can create a new session normally.
    await act(async () => trayCommand({ command: 'new-session' }));
    expect(container.querySelectorAll('.session-bar select option')).toHaveLength(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(read().sessions).toHaveLength(3);
    expect(read().sessions.find(s => s.id === other.id)).toEqual(other);
  } finally {
    // Settle the controlled promise even on baseline assertion failure.
    await act(async () => rejectPending(new Error('Fictional test cleanup')));
    await act(async () => root.unmount());
    vi.useRealTimers(); container.remove();
    if (showModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', showModal);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Current interview JSON and the default resume/question bank use independent
// stores. If only the latter fails, a generic error leaves the user unable
// to tell what was actually saved. Exercise the real App callbacks and a
// real SQLite rollback; the prewarm IPC is an inert mock.
it.each(['zh', 'en'] as const)('reports partial material saves and successful retry (%s)', async (lang) => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-material-partial-'));
  const file = join(dir, 'sessions.json');
  const bankFile = join(dir, 'library.sqlite');
  const store = new SessionStore(file);
  const bank = new InterviewLibraryStore(bankFile);
  const db = new DatabaseSync(bankFile);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  settings.ui.lang = lang;
  const a = { id: 'A', name: 'Fictional A', createdAt: 1, turns: [], segments: [], resumeName: 'old', resumeText: 'Old fictional CV', jdText: 'Old JD' };
  const b = { id: 'B', name: 'Fictional B', createdAt: 2, turns: [], segments: [], resumeName: 'other', resumeText: 'Other CV', jdText: 'Other JD' };
  store.save({ sessions: [a, b], currentId: 'A' });
  const original = bank.save({ resumeName: 'old', resumeText: a.resumeText, resumeSource: 'original', questions: ['Original fictional question?'] });
  const saveSessions = vi.fn(async (data: SessionsFile) => store.save(data));
  const saveLibrary = vi.fn(async (data: InterviewLibraryUpdate) => bank.save(data));
  const subscribe = () => () => undefined;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => bank.get(), saveSessions, saveLibrary,
    onAsrEvent: subscribe, onCaptureTrace: subscribe, onLlmEvent: subscribe, onShotHotkey: subscribe,
    onTrayCommand: subscribe, asrReplay: async () => ({}), prewarm: vi.fn(),
  });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const dialog = () => container.querySelector<HTMLDialogElement>('.material-dialog');
  const read = () => new SessionStore(file).load();
  const readBank = () => {
    const reopened = new InterviewLibraryStore(bankFile);
    try { return reopened.get(); } finally { reopened.close(); }
  };
  const click = async (label: RegExp, scope: ParentNode = container) => {
    const button = [...scope.querySelectorAll('button')].find(el => label.test(el.textContent ?? ''));
    expect(button).toBeDefined(); await act(async () => button!.click());
  };
  const edit = async (slot: string, value: string) => {
    const field = dialog()!.querySelector<HTMLTextAreaElement>(`textarea[data-library="${slot}"]`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const save = () => click(/保存并用于本场|Save and use for this session/, dialog()!);
  const status = () => dialog()!.querySelector('[role="status"]')?.textContent;
  try {
    await act(async () => root.render(<App />));
    await click(/^面试资料$|^Materials$/);
    await edit('resume', 'New fictional CV');
    await edit('jd', 'New fictional JD');

    // First stage fails: nothing was written in either store.
    saveSessions.mockRejectedValueOnce(new Error('Synthetic session write failure'));
    await save();
    expect(read().sessions).toEqual([a, b]);
    expect(readBank()).toEqual(original);
    expect(saveLibrary).not.toHaveBeenCalled();
    expect(status()).toContain('Synthetic session write failure');
    const sessionMessage = status();

    // Second stage fails inside the actual SQLite transaction after the file
    // write completed. Both the draft and the distinction must remain visible.
    db.exec("CREATE TRIGGER fail_bank_delete BEFORE DELETE ON questions BEGIN SELECT RAISE(ABORT, 'Synthetic bank write denied'); END");
    await save();
    expect(read().sessions[0]).toMatchObject({ id: 'A', resumeText: 'New fictional CV', jdText: 'New fictional JD' });
    expect(read().sessions[1]).toEqual(b);
    expect(readBank()).toEqual(original);
    expect(saveLibrary).toHaveBeenCalledTimes(1);
    expect(status()).toContain('Synthetic bank write denied');
    const bankMessage = status();
    expect(dialog()!.querySelector<HTMLTextAreaElement>('[data-library="resume"]')!.value).toBe('New fictional CV');
    expect(dialog()!.querySelector<HTMLTextAreaElement>('[data-library="jd"]')!.value).toBe('New fictional JD');
    db.exec('DROP TRIGGER fail_bank_delete');
    await save();
    expect(dialog()).toBeNull();
    expect(readBank().resumeText).toBe('New fictional CV');
    expect(readBank().questions).toEqual(original.questions);
    expect(read().sessions[1]).toEqual(b);
    await click(/^面试资料$|^Materials$/);
    expect(dialog()!.querySelector<HTMLTextAreaElement>('[data-library="resume"]')!.value).toBe('New fictional CV');
    expect(status()).toBeFalsy();
    expect.soft(sessionMessage).toContain(lang === 'zh' ? '本场资料未确认保存，尚未保存题库或默认简历' : 'Session materials save was not confirmed; question bank and default resume were not saved');
    expect.soft(bankMessage).toContain(lang === 'zh' ? '本场资料已保存，但题库或默认简历未确认保存' : 'Session materials were saved, but question bank or default resume save was not confirmed');
  } finally {
    await act(async () => root.unmount()); container.remove();
    if (showModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', showModal);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    vi.unstubAllGlobals(); db.close(); bank.close(); rmSync(dir, { recursive: true, force: true });
  }
});
