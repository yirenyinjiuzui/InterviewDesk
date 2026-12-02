// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.load(),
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
