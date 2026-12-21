// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { SessionStore } from '../electron/sessions';
import { SettingsStore, plainCipher } from '../electron/settings';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LlmEvent, SessionsFile } from '../shared/protocol';

it('preserves the partial card, hides pin/rewrite actions, and retries with a new id; old events stay ignored', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const dir = mkdtempSync(join(tmpdir(), 'mc006-ui-'));
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el);
  try {
    const settings = new SettingsStore(join(dir, 'fake-settings.json'), plainCipher).getPublic();
    settings.llm = { ...settings.llm, apiKeySet: true };
    const subscribe = () => () => undefined;
    const ask = vi.fn();
    const memoUpdate = vi.fn(async () => '');
    const historyPath = join(dir, 'fake-sessions.json');
    const store = new SessionStore(historyPath);
    const saveSessions = vi.fn(async (value: SessionsFile) => { store.save(value); });
    let event!: (value: LlmEvent) => void;
    vi.stubGlobal('mc', {
      platform: 'win32', getSettings: async () => settings,
      loadSessions: async () => ({ sessions: [{ id: 'fixture', name: 'Fictional session', turns: [], segments: [], createdAt: 1 }], currentId: 'fixture' }),
      getLibrary: async () => ({ questions: [] }), saveSessions,
      onLlmEvent: (callback: typeof event) => { event = callback; return subscribe(); },
      onAsrEvent: subscribe, onCaptureTrace: subscribe, onShotHotkey: subscribe, onTrayCommand: subscribe, asrReplay: async () => ({}),
      llmAsk: ask, memoUpdate, prewarm: vi.fn(),
    });
    await act(async () => root.render(<App />));
    const input = el.querySelector<HTMLInputElement>('.answer-input input')!;
    const submit = el.querySelector<HTMLButtonElement>('.answer-input button')!;
    expect(submit.disabled).toBe(false);
    await act(async () => { input.value = 'Fictional question'; submit.click(); });
    const old = ask.mock.calls[0][0].requestId;
    await act(async () => {
      event({ requestId: old, kind: 'delta', text: 'I would start by' });
      event({ requestId: old, kind: 'error', message: '回答中断 / Answer interrupted', partialText: 'I would start by', incomplete: true });
    });
    const card = () => el.querySelector('.turn')!;
    expect(card().textContent).toContain('I would start by');
    expect(card().querySelector('[role=alert]')?.textContent).toContain('Answer interrupted');
    expect(card().querySelector('.answer-actions')).toBeNull();
    await act(async () => {
      [...card().querySelectorAll('button')].find((button) => /重新生成|Regenerate/.test(button.textContent ?? ''))!.click();
    });
    expect(ask).toHaveBeenCalledTimes(2);
    const fresh = ask.mock.calls[1][0].requestId;
    expect(fresh).not.toBe(old);
    expect(ask.mock.calls[1][0]).toMatchObject({ mode: 'free', freeQuestion: 'Fictional question', history: [] });
    await act(async () => {
      event({ requestId: old, kind: 'delta', text: 'should not append' });
      event({ requestId: old, kind: 'done', text: 'should not replace' });
      event({ requestId: fresh, kind: 'done', text: 'New complete answer' });
    });
    expect(card().textContent).not.toMatch(/should not append|should not replace/);
    const completedCard = el.querySelectorAll('.turn')[1];
    expect(completedCard.textContent).toContain('New complete answer');
    expect(completedCard.querySelector('.answer-actions')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(410); });
    expect(memoUpdate).toHaveBeenCalledExactlyOnceWith({ memo: '', question: 'Fictional question', answer: 'New complete answer' });
    expect(new SessionStore(historyPath).load().sessions[0].turns.map(({ id, status, text }) => ({ id, status, text }))).toEqual([
      { id: old, status: 'error', text: 'I would start by' },
      { id: fresh, status: 'done', text: 'New complete answer' },
    ]);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  }
});
