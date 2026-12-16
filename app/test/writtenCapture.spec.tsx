// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { defaultSettings } from '../electron/settings';
import type { SessionsFile, TrayCommandPayload } from '../shared/protocol';
import { VISION_SLOTS } from '../shared/visionSlots';

let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function written(models: number, hasCard = false) {
  const settings = defaultSettings('win32');
  settings.ui.workspace = 'written';
  settings.ui.lang = 'zh';
  const slots = VISION_SLOTS.slice(0, models).map(model => ({
    model, baseUrl: 'https://example.invalid', enabled: true, apiKeySet: true,
  }));
  const vision = { ...slots[0], additional: slots.slice(1) };
  const pinned = [{ id: 'script', title: '保留', text: '讲稿' }];
  const turns = hasCard ? [{ id: 'prev', label: '上一题', kind: 'vision', status: 'done', text: '上一题答案' }] : [];
  const sessions = [
    { id: 'A', name: '笔试 A', workspace: 'written', createdAt: 1, turns },
    { id: 'B', name: '笔试 B', workspace: 'written', createdAt: 2, turns: [] },
    { id: 'I', name: '面试', workspace: 'interview', createdAt: 3, turns: [], scripts: pinned },
  ];
  const pickRegion = vi.fn<() => Promise<string | null>>();
  const shotAsk = vi.fn();
  const saveSessions = vi.fn(async (_data: SessionsFile) => {});
  const subscribe = () => () => undefined;
  let tray!: (event: TrayCommandPayload) => void;
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => ({ ...settings, vision }),
    setSettings: async ({ ui }: { ui: { workspace: string } }) => ({ ...settings, vision, ui: { ...settings.ui, ...ui } }),
    loadSessions: async () => ({ sessions, currentId: 'A', existingFile: true }), saveSessions,
    getLibrary: async () => ({ resumeName: '', resumeText: '', resumeSource: '', questions: [] }),
    pickRegion, shotAsk, onTrayCommand: (cb: typeof tray) => { tray = cb; return () => undefined; },
    onShotHotkey: subscribe, onLlmEvent: subscribe, onCaptureTrace: subscribe, onAsrEvent: subscribe,
    asrReplay: async () => ({}), prewarm: vi.fn(),
  });
  await act(async () => root.render(<App />));
  const pending = async () => {
    let finish!: (image: string | null) => void;
    let fail!: (error: Error) => void;
    pickRegion.mockImplementationOnce(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
    await capture();
    return { finish, fail };
  };
  const cards = () => document.querySelectorAll('.written-output article');
  const click = (name: string) => act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('.written-toolbar button')].find(b => b.textContent === name)!.click();
  });
  const command = (command: TrayCommandPayload['command']) => act(async () => tray({ command }));
  const clear = (button: boolean) => button ? click('清空') : command('clear-answers');
  const capture = () => click('截图');
  const savedTurns = async () => {
    await act(async () => vi.advanceTimersByTimeAsync(401));
    const saved = saveSessions.mock.calls.at(-1)![0].sessions;
    expect(saved.find(s => s.id === 'B')?.turns).toEqual([]);
    expect(saved.find(s => s.id === 'I')?.scripts).toEqual(pinned);
    return saved.find(s => s.id === 'A')!.turns;
  };
  expect(cards()).toHaveLength(hasCard ? 1 : 0);
  return { pickRegion, shotAsk, cards, clear, command, capture, pending, savedTurns };
}

const oldImage = 'data:image/png;base64,b2xk';
const newImage = 'data:image/png;base64,bmV3';

it.each([[true, true], [true, false], [false, true], [false, false]])(
  'ignores pending screenshots after clear (button=%s, prior card=%s)', async (button, hasCard) => {
    const ui = await written(4, hasCard);
    const { finish } = await ui.pending();
    await ui.clear(button);
    expect(ui.cards()).toHaveLength(0);
    await act(async () => finish(oldImage));
    expect.soft(ui.shotAsk).not.toHaveBeenCalled();
    expect.soft(ui.cards()).toHaveLength(0);
    expect(await ui.savedTurns()).toHaveLength(0);
  },
);

it.each([true, false])('allows an immediate fresh capture and ignores stale errors (button=%s)', async button => {
  const ui = await written(button ? 1 : 4);
  const { fail } = await ui.pending();
  ui.pickRegion.mockResolvedValueOnce(newImage);
  await ui.clear(button);
  await ui.capture();
  await ui.capture();
  await act(async () => fail(new Error('旧取图失败')));
  expect.soft(document.body.textContent).not.toContain('旧取图失败');
  expect(ui.pickRegion).toHaveBeenCalledTimes(2);
  const expected = VISION_SLOTS.slice(0, button ? 1 : 4);
  expect(ui.shotAsk.mock.calls.map(([p]) => [p.visionSlot, p.imageDataUrl])).toEqual(expected.map(id => [id, newImage]));
  expect(ui.cards()).toHaveLength(expected.length);
  expect(await ui.savedTurns()).toHaveLength(expected.length);
});

it.each([1, 4])('submits only the new image to each of %i models when the old image arrives last', async models => {
  const ui = await written(models);
  const old = await ui.pending();
  await ui.clear(true);
  await act(async () => vi.advanceTimersByTimeAsync(700));
  const fresh = await ui.pending();
  await act(async () => fresh.finish(newImage));
  await act(async () => old.finish(oldImage));
  expect(ui.shotAsk.mock.calls.map(([p]) => p.imageDataUrl)).toEqual(Array(models).fill(newImage));
  expect(ui.cards()).toHaveLength(models);
  expect(await ui.savedTurns()).toHaveLength(models);
});

it.each([1, 4])('keeps cancellation and the 700 ms limit without clearing (%i models)', async models => {
  const ui = await written(models);
  const first = await ui.pending();
  await act(async () => first.finish(null));
  await act(async () => vi.advanceTimersByTimeAsync(699));
  await ui.capture();
  expect(ui.pickRegion).toHaveBeenCalledTimes(1);
  expect(ui.shotAsk).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  const next = await ui.pending();
  await act(async () => next.finish(newImage));
  expect(ui.shotAsk.mock.calls.map(([p]) => p.visionSlot)).toEqual(VISION_SLOTS.slice(0, models));
  expect(await ui.savedTurns()).toHaveLength(models);
});

it.each(['stop', 'session', 'workspace'])('drops pending images after %s changes', async action => {
  const ui = await written(4);
  const old = await ui.pending();
  if (action === 'stop') await ui.command('stop-all-answers');
  if (action === 'session') await act(async () => {
    const select = document.querySelector<HTMLSelectElement>('.written-toolbar select')!;
    select.value = 'B';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  if (action === 'workspace') await act(async () => document.querySelector<HTMLButtonElement>('[role="tab"]')!.click());
  await act(async () => old.finish(oldImage));
  expect(ui.shotAsk).not.toHaveBeenCalled();
  expect(ui.cards()).toHaveLength(0);
});
