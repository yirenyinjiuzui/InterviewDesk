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
import type { SessionsFile } from '../shared/protocol';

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
