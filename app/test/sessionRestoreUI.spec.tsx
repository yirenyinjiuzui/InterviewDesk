// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../src/App';
import { SessionStore } from '../electron/sessions';
import { SettingsStore, plainCipher } from '../electron/settings';
import type { SessionsFile, TrayCommandPayload } from '../shared/protocol';
import { LoopbackCapture } from '../src/audio/loopbackCapture';

let dir: string;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  dir = mkdtempSync(join(tmpdir(), 'mc-history-ui-'));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([false, true])('preserves restored BOM bytes through UI initialization and saves first real selection (pretty=%s)', async (pretty) => {
  const history: SessionsFile = { sessions: [
    { id: 'A', name: '虚构面试 A', createdAt: 1, turns: [], segments: [], resumeText: '虚构简历' },
    { id: 'B', name: '虚构面试 B', createdAt: 2, turns: [], segments: [], jdText: '虚构岗位' },
  ], currentId: 'B' };
  const file = join(dir, 'sessions.json');
  const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(history, null, pretty ? 2 : 0))]);
  writeFileSync(file, original);
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  const saveSessions = vi.fn(async (data: SessionsFile) => store.save(data));
  const subscribe = () => () => undefined;
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => ({ resumeName: '', resumeText: '', resumeSource: '', questions: [] }),
    saveSessions, onAsrEvent: subscribe, onCaptureTrace: subscribe, onLlmEvent: subscribe,
    onShotHotkey: subscribe, onTrayCommand: subscribe, asrReplay: async () => ({}), prewarm: vi.fn(),
  });
  await act(async () => root.render(<App />));
  const select = container.querySelector<HTMLSelectElement>('select.session-select')!;
  expect(select.value).toBe('B');
  expect(select.textContent).toContain('虚构面试 A');
  await act(async () => vi.advanceTimersByTimeAsync(1400));
  expect(saveSessions).not.toHaveBeenCalled();
  expect(readFileSync(file)).toEqual(original);
  await act(async () => {
    select.value = 'A';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(401));
  expect(saveSessions).toHaveBeenCalledTimes(1);
  expect(new SessionStore(file).load()).toEqual({ ...history, currentId: 'A' });
  await act(async () => {
    select.value = 'B';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(401));
  expect(saveSessions).toHaveBeenCalledTimes(2);
  expect(new SessionStore(file).load()).toEqual(history);
});

it.each([[true, false], [true, true], [false, true]])('preserves an existing empty history until first real edit (BOM=%s, default material=%s)', async (bom, hasResume) => {
  const file = join(dir, 'sessions.json');
  const json = Buffer.from('{"sessions":[],"currentId":null}');
  const original = bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), json]) : json;
  writeFileSync(file, original);
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  const library = { resumeName: hasResume ? '虚构资料.txt' : '', resumeText: hasResume ? '虚构默认简历' : '', resumeSource: '', questions: [] };
  const saveSessions = vi.fn(async (data: SessionsFile) => store.save(data));
  const subscribe = () => () => undefined;
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => library, saveSessions, onAsrEvent: subscribe, onCaptureTrace: subscribe,
    onLlmEvent: subscribe, onShotHotkey: subscribe, onTrayCommand: subscribe, asrReplay: async () => ({}), prewarm: vi.fn(),
  });
  await act(async () => root.render(<App />));
  const select = () => container.querySelector<HTMLSelectElement>('select.session-select')!;
  expect(select().options.length).toBe(1);
  const firstId = select().value;
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(saveSessions).not.toHaveBeenCalled();
  expect(readFileSync(file)).toEqual(original);
  const add = [...container.querySelectorAll('button')].find(button => button.textContent === '＋')!;
  await act(async () => add.click());
  expect(select().options.length).toBe(2);
  await act(async () => vi.advanceTimersByTimeAsync(401));
  expect(saveSessions).toHaveBeenCalledTimes(1);
  const saved = new SessionStore(file).load();
  expect(saved.sessions.map(session => session.id)).toContain(firstId);
  expect(saved.sessions).toHaveLength(2);
  expect(saved.currentId).toBe(select().value);
  expect(saved.sessions[0].resumeText ?? '').toBe(library.resumeText);
});


it('still automatically persists the first session when no history file exists', async () => {
  const file = join(dir, 'sessions.json');
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  const saveSessions = vi.fn(async (data: SessionsFile) => store.save(data));
  const subscribe = () => () => undefined;
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => ({ resumeName: '', resumeText: '', resumeSource: '', questions: [] }),
    saveSessions, onAsrEvent: subscribe, onCaptureTrace: subscribe, onLlmEvent: subscribe,
    onShotHotkey: subscribe, onTrayCommand: subscribe, asrReplay: async () => ({}), prewarm: vi.fn(),
  });
  expect(existsSync(file)).toBe(false);
  await act(async () => root.render(<App />));
  const select = container.querySelector<HTMLSelectElement>('select.session-select')!;
  expect(select.options.length).toBe(1);
  await act(async () => vi.advanceTimersByTimeAsync(401));
  expect(saveSessions).toHaveBeenCalledTimes(1);
  const saved = new SessionStore(file).load();
  expect(saved.sessions).toHaveLength(1);
  expect(saved.currentId).toBe(select.value);
});

it('protects a history whose saved workspace would otherwise hide a session', async () => {
  const file = join(dir, 'sessions.json');
  const history: SessionsFile = { sessions: [
    { id: 'A', name: 'Synthetic hidden', createdAt: 1, turns: [], workspace: 'archive' as never },
    { id: 'B', name: 'Synthetic visible', createdAt: 2, turns: [], workspace: 'interview' },
  ], currentId: 'A' };
  const original = Buffer.from(JSON.stringify(history));
  writeFileSync(file, original);
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  const saveSessions = vi.fn(async (data: SessionsFile) => store.save(data));
  const subscribe = () => () => undefined;
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => ({ resumeName: '', resumeText: '', resumeSource: '', questions: [] }),
    saveSessions, onAsrEvent: subscribe, onCaptureTrace: subscribe, onLlmEvent: subscribe,
    onShotHotkey: subscribe, onTrayCommand: subscribe, asrReplay: async () => ({}), prewarm: vi.fn(),
  });
  await act(async () => root.render(<App />));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Cannot read session history');
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(saveSessions).not.toHaveBeenCalled();
  expect(readFileSync(file)).toEqual(original);
  await act(async () => root.unmount());
  history.sessions[0].workspace = 'interview';
  writeFileSync(file, JSON.stringify(history));
  root = createRoot(container);
  await act(async () => root.render(<App />));
  const select = container.querySelector<HTMLSelectElement>('select.session-select')!;
  expect(select.value).toBe('A');
  expect(select.textContent).toContain('Synthetic hidden');
});

it.each([
  ['A', { turns: [null] }], ['A', { segments: [null] }], ['A', { scripts: [null] }],
  ['A', { segments: [{ id: 1, text: null }] }],
  ['B', { segments: [{ id: 1, text: 'Original', translation: ['nontext'] }] }],
  ['A', { materialSources: {resume:{sessionName:42,copiedAt:1}} }],
  ['B', { materialSources: {jd:{sessionName:'Synthetic',copiedAt:'bad'}} }],
])('shows recovery and preserves a damaged nested history (current=%s, %j)', async (currentId, broken) => {
  const file = join(dir, 'sessions.json');
  const original = Buffer.from(JSON.stringify({ sessions: [
    { id: 'A', name: 'Synthetic A', createdAt: 1, turns: [], ...broken },
    { id: 'B', name: 'Synthetic B', createdAt: 2, turns: [] },
  ], currentId }));
  writeFileSync(file, original);
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  const saveSessions = vi.fn(async (data: SessionsFile) => store.save(data));
  const subscribe = () => () => undefined;
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => ({ resumeName: '', resumeText: '', resumeSource: '', questions: [] }),
    saveSessions, onAsrEvent: subscribe, onCaptureTrace: subscribe,
    onLlmEvent: subscribe, onShotHotkey: subscribe, onTrayCommand: subscribe, asrReplay: async () => ({}), prewarm: vi.fn(),
  });
  await act(async () => root.render(<App />));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Cannot read session history');
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(saveSessions).not.toHaveBeenCalled();
  expect(readFileSync(file)).toEqual(original);
});

it('saves manual review notes explicitly in the selected stopped session; failed saves keep the draft', async () => {
  const history: SessionsFile = { sessions: [
    { id: 'A', name: '虚构面试 A', createdAt: 1, turns: [], segments: [{ id: 1, text: 'Synthetic A', speaker: 'me', startTs: 1, endTs: 2 }], reviewNote: '旧笔记 A' },
    { id: 'B', name: '虚构面试 B', createdAt: 2, turns: [], segments: [{ id: 1, text: 'Synthetic B', speaker: 'them', startTs: 3, endTs: 4 }], reviewNote: '原笔记 B' },
  ], currentId: 'A' };
  const file = join(dir, 'sessions.json');
  writeFileSync(file, JSON.stringify(history));
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  settings.ui.lang = 'zh';
  const saveSessions = vi.fn(async (data: SessionsFile) => store.save(data));
  const subscribe = () => () => undefined;
  const prewarm = vi.fn();
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => ({ resumeName: '', resumeText: '', resumeSource: '', questions: [] }),
    saveSessions, onAsrEvent: subscribe, onCaptureTrace: subscribe, onLlmEvent: subscribe,
    onShotHotkey: subscribe, onTrayCommand: subscribe, asrReplay: async () => ({}), prewarm,
  });
  const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
  const click = async (text: string) => act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === text)!.click());
  const note = () => container.querySelector<HTMLTextAreaElement>('dialog textarea')!;
  const edit = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note(), value);
    note().dispatchEvent(new Event('input', { bubbles: true }));
  });
  const closeCleanNote = async () => {
    note().focus();
    await act(async () => note().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(note()).toBeNull();
    expect(document.activeElement?.textContent).toBe('复盘：个人笔记');
  };
  try {
    await act(async () => root.render(<App />));
    await click('复盘：个人笔记');
    expect(note().value).toBe('旧笔记 A');
    expect(note().closest('dialog')!.getAttribute('closedby')).toBe('none');
    await closeCleanNote();
    await click('复盘：个人笔记');
    await edit('复盘 A\n进一步练习');
    expect(saveSessions).not.toHaveBeenCalled();
    let platformCloseRequests = 0;
    const closeWithEscape = async (options: KeyboardEventInit = {}) => act(async () => {
      const dialog = note().closest('dialog')!;
      const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...options });
      if (!document.activeElement!.dispatchEvent(key) || options.isComposing || !dialog.contains(document.activeElement)) return;
      // jsdom lacks native modal close watchers. Model the desktop sequence:
      // the first cancel can be prevented; a second Escape need not be cancelable.
      const cancel = new Event('cancel', { cancelable: platformCloseRequests++ === 0 });
      if (dialog.dispatchEvent(cancel)) dialog.open = false;
    });
    const keepEditing = () => [...container.querySelectorAll('button')].find(button => button.textContent === '继续编辑');
    note().focus();
    await closeWithEscape({ isComposing: true });
    expect(keepEditing()).toBeUndefined();
    expect(document.activeElement).toBe(note());
    await closeWithEscape();
    expect(container.textContent).toContain('笔记有未保存的修改');
    expect(document.activeElement).toBe(keepEditing());
    await closeWithEscape();
    expect(note().closest('dialog')!.open).toBe(true);
    expect(keepEditing()).toBeUndefined();
    expect(document.activeElement).toBe(note());
    expect(note().value).toBe('复盘 A\n进一步练习');
    await closeWithEscape();
    await closeWithEscape({ repeat: true });
    expect(document.activeElement).toBe(keepEditing());
    await closeWithEscape();
    expect(platformCloseRequests).toBe(0);
    await click('关闭');
    expect(document.activeElement).toBe(keepEditing());
    await closeWithEscape();
    expect(document.activeElement).toBe(note());
    expect(note().closest('dialog')!.open).toBe(true);
    await click('关闭');
    await click('继续编辑');
    expect(document.activeElement).toBe(note());
    expect(saveSessions).not.toHaveBeenCalled();
    const startSaveWithFocusedButton = async (mode: 'keyboard' | 'mouse') => {
      const saveButton = [...container.querySelectorAll('dialog button')].find(button => button.textContent === '保存笔记') as HTMLButtonElement;
      expect(saveButton.disabled).toBe(false);
      saveButton.focus();
      await act(async () => {
        if (mode === 'keyboard') {
          expect(saveButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))).toBe(true);
        }
        // jsdom does not provide Enter's native button activation.
        saveButton.click();
      });
      expect(saveButton.disabled).toBe(true);
      // Match Chromium's focus loss when the active save button is disabled.
      if (document.activeElement !== document.body) {
        const focusSink = document.body.appendChild(document.createElement('button'));
        focusSink.focus();
        focusSink.blur();
        focusSink.remove();
      }
      expect(document.activeElement).toBe(document.body);
    };
    let finishSave!: () => void;
    saveSessions.mockImplementationOnce(data => new Promise<void>(resolve => {
      finishSave = () => { store.save(data); resolve(); };
    }));
    await startSaveWithFocusedButton('keyboard');
    await act(async () => finishSave());
    expect(container.textContent).toContain('已保存到本场历史');
    expect(new SessionStore(file).load().sessions.map(s => s.reviewNote)).toEqual(['复盘 A\n进一步练习', '原笔记 B']);
    expect(new SessionStore(file).load().sessions.map(s => s.segments)).toEqual(history.sessions.map(s => s.segments));
    await closeWithEscape();
    expect(note()).toBeNull();
    expect(document.activeElement?.textContent).toBe('复盘：个人笔记');
    await click('复盘：个人笔记');
    await edit('未保存的新编辑');
    await click('关闭'); await click('放弃未保存修改');
    await click('复盘：个人笔记');
    expect(note().value).toBe('复盘 A\n进一步练习');
    await click('关闭');
    const select = container.querySelector<HTMLSelectElement>('select.session-select')!;
    await act(async () => { select.value = 'B'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => vi.advanceTimersByTimeAsync(401));
    await click('复盘：个人笔记');
    expect(note().value).toBe('原笔记 B');
    const diskBeforeFailure = readFileSync(file);
    let rejectSave!: (error: Error) => void;
    saveSessions.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectSave = reject; }));
    await edit('未保存 B');
    await startSaveWithFocusedButton('mouse');
    const attemptedSaves = saveSessions.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(saveSessions).toHaveBeenCalledTimes(attemptedSaves);
    expect(readFileSync(file)).toEqual(diskBeforeFailure);
    await act(async () => rejectSave(new Error('Synthetic save failure')));
    expect(container.textContent).toContain('保存失败');
    expect(note().value).toBe('未保存 B');
    expect(readFileSync(file)).toEqual(diskBeforeFailure);
    await closeWithEscape();
    expect(document.activeElement).toBe(keepEditing());
    await closeWithEscape();
    expect(document.activeElement).toBe(note());
    expect(note().value).toBe('未保存 B');
    saveSessions.mockImplementationOnce(data => new Promise<void>(resolve => {
      finishSave = () => { store.save(data); resolve(); };
    }));
    await startSaveWithFocusedButton('mouse');
    const dialog = note().closest('dialog')!;
    dialog.tabIndex = -1;
    dialog.focus();
    expect(document.activeElement).toBe(dialog);
    await act(async () => finishSave());
    expect(document.activeElement).toBe(dialog);
    expect(new SessionStore(file).load().sessions.map(s => s.reviewNote)).toEqual(['复盘 A\n进一步练习', '未保存 B']);
    await closeWithEscape();
    expect(note()).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(401));
    expect(new SessionStore(file).load().sessions.map(s => s.reviewNote)).toEqual(['复盘 A\n进一步练习', '未保存 B']);
    expect(prewarm.mock.calls.every(args => !JSON.stringify(args).includes('进一步练习') && !JSON.stringify(args).includes('未保存 B'))).toBe(true);
  } finally {
    if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow);
    else delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
  }
});

it('preserves per-session drafts across tray navigation and capture and leaves failed note-only saves untouched', async () => {
  const history: SessionsFile = { sessions: [
    { id: 'D', name: 'Note only', createdAt: 1, turns: [{ id: 'old', kind: 'free', label: 'Fictional old question', text: 'Fictional old answer', status: 'done' }], segments: [], reviewNote: 'Note only' },
    { id: 'A', name: 'Synthetic A', createdAt: 2, turns: [], segments: [{ id: 1, text: 'Synthetic original', speaker: 'me', startTs: 1, endTs: 2 }], reviewNote: 'A saved' },
  ], currentId: 'D' };
  const file = join(dir, 'sessions.json');
  const original = Buffer.from(JSON.stringify(history, null, 2));
  writeFileSync(file, original);
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  settings.ui.lang = 'zh';
  const saveSessions = vi.fn(async (data: SessionsFile) => store.save(data));
  const subscribe = () => () => undefined;
  let tray!: (payload: TrayCommandPayload) => void;
  const start = vi.spyOn(LoopbackCapture.prototype, 'start').mockResolvedValue(undefined);
  const stop = vi.spyOn(LoopbackCapture.prototype, 'stop').mockResolvedValue(undefined);
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => ({ resumeName: '', resumeText: '', resumeSource: '', questions: [] }),
    saveSessions, onAsrEvent: subscribe, onCaptureTrace: subscribe, onLlmEvent: subscribe,
    onShotHotkey: subscribe, onTrayCommand: (cb: typeof tray) => { tray = cb; return () => undefined; },
    asrReplay: async () => ({}), prewarm: vi.fn(), captureChannel: vi.fn(), captureStarted: vi.fn(), captureStopped: vi.fn(),
  });
  const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
  const click = async (text: string) => act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === text)!.click());
  const note = () => container.querySelector<HTMLTextAreaElement>('dialog textarea')!;
  const edit = async (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note(), value);
    note().dispatchEvent(new Event('input', { bubbles: true }));
  });
  const select = async (id: string) => act(async () => {
    const element = container.querySelector<HTMLSelectElement>('select.session-select')!;
    element.value = id; element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  try {
    await act(async () => root.render(<App />));
    await click('复盘：个人笔记');
    await edit('');
    // Inject the IPC save error directly; the storage suite tests OS rename failures.
    saveSessions.mockRejectedValueOnce(new Error('Synthetic archive write failure'));
    await click('保存笔记');
    expect(note().value).toBe('');
    expect(container.textContent).toContain('保存失败');
    expect(readFileSync(file)).toEqual(original);
    const attempted = saveSessions.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(saveSessions).toHaveBeenCalledTimes(attempted);
    expect(readFileSync(file)).toEqual(original);
    await click('保存笔记');
    expect(new SessionStore(file).load().sessions[0].reviewNote).toBe('');
    await select('A');
    await act(async () => vi.advanceTimersByTimeAsync(401));
    await click('复盘：个人笔记');
    await edit('A unsaved after navigation');
    await act(async () => tray({ command: 'new-session' }));
    expect(note()).toBeNull();
    await select('A');
    await click('复盘：个人笔记');
    expect(note().value).toBe('A unsaved after navigation');
    // Simulate the normal capture state transitions without recording audio.
    await act(async () => window.__mcAutoStart?.());
    expect(start).toHaveBeenCalled();
    expect(note()).toBeNull();
    expect(container.textContent).not.toContain('复盘：个人笔记');
    await act(async () => tray({ command: 'toggle-capture' }));
    expect(stop).toHaveBeenCalled();
    await click('复盘：个人笔记');
    expect(note().value).toBe('A unsaved after navigation');
    // Pending explicit note failure must not discard a real concurrent new session.
    let rejectSave!: (error: Error) => void;
    saveSessions.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectSave = reject; }));
    await click('保存笔记');
    const pendingAttempts = saveSessions.mock.calls.length;
    await act(async () => tray({ command: 'new-session' }));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(saveSessions).toHaveBeenCalledTimes(pendingAttempts);
    await act(async () => rejectSave(new Error('Synthetic delayed save failure')));
    await act(async () => vi.advanceTimersByTimeAsync(401));
    expect(saveSessions).toHaveBeenCalledTimes(pendingAttempts + 1);
    const concurrentHistory = new SessionStore(file).load();
    expect(concurrentHistory.sessions).toHaveLength(4);
    expect(concurrentHistory.sessions.find(s => s.id === 'A')?.reviewNote).toBe('A saved');
    await select('A'); await click('复盘：个人笔记');
    expect(note().value).toBe('A unsaved after navigation');
    expect(container.textContent).toContain('保存失败');
    await act(async () => window.__mcAutoStart?.());
    expect(note()).toBeNull();
    await act(async () => tray({ command: 'toggle-capture' }));
    await click('复盘：个人笔记');
    expect(note().value).toBe('A unsaved after navigation');
    expect(container.textContent).toContain('保存失败');
    await click('关闭'); await click('放弃未保存修改');
    await click('复盘：个人笔记');
    expect(note().value).toBe('A saved');
  } finally {
    start.mockRestore(); stop.mockRestore();
    if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow);
    else delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
  }
});


it('blocks ambiguous pinned-script IDs on restore, and removes only one valid copy after reopen', async () => {
  const file = join(dir, 'sessions.json');
  const second = { id: 'duplicate', title: 'Same title', text: 'Fictional second script' };
  const other = { id: 'duplicate', title: 'Same title', text: 'Other interview script' };
  const history: SessionsFile = { sessions: [
    { id: 'A', name: 'Fictional A', createdAt: 1, turns: [], segments: [], scripts: [
      { id: 'duplicate', title: 'Same title', text: 'Fictional first script' }, second ] },
    { id: 'B', name: 'Fictional B', createdAt: 2, turns: [], segments: [], scripts: [other] },
    { id: 'W', name: 'Fictional written', createdAt: 3, workspace: 'written', turns: [], segments: [] },
  ], currentId: 'A' };
  const original = Buffer.from(JSON.stringify(history));
  writeFileSync(file, original);
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  const saveSessions = vi.fn(async (data: SessionsFile) => store.save(data));
  const subscribe = () => () => undefined;
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => ({ resumeName: '', resumeText: '', resumeSource: '', questions: [] }),
    saveSessions, onAsrEvent: subscribe, onCaptureTrace: subscribe, onLlmEvent: subscribe,
    onShotHotkey: subscribe, onTrayCommand: subscribe, asrReplay: async () => ({}), prewarm: vi.fn(),
  });
  await act(async () => root.render(<App />));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Cannot read session history');
  expect(container.querySelector('.pinned-script')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(saveSessions).not.toHaveBeenCalled();
  expect(readFileSync(file)).toEqual(original);

  // A separately corrected synthetic copy can reopen. Equal titles and IDs
  // in different sessions are allowed; only the selected copy is removed.
  await act(async () => root.unmount());
  history.sessions[0].scripts![0].id = 'first';
  const corrected = Buffer.from(JSON.stringify(history));
  writeFileSync(file, corrected);
  root = createRoot(container);
  await act(async () => root.render(<App />));
  expect(container.querySelectorAll('.pinned-script')).toHaveLength(2);
  expect(readFileSync(file)).toEqual(corrected);
  const remove = [...container.querySelectorAll<HTMLButtonElement>('.pinned-script button')]
    .find(button => button.textContent === '移除讲稿' || button.textContent === 'Remove script')!;
  await act(async () => remove.click());
  await act(async () => vi.advanceTimersByTimeAsync(401));
  expect(new SessionStore(file).load()).toEqual({ ...history, sessions: [
    { ...history.sessions[0], scripts: [second] }, history.sessions[1], history.sessions[2],
  ] });
});
