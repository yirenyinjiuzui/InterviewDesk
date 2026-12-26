// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultSettings } from '../electron/settings';
import { App } from '../src/App';
import { OnboardingApp } from '../src/onboarding/OnboardingApp';
import { LocalAudioCheck } from '../src/components/LocalAudioCheck';
import { MicCapture } from '../src/audio/micCapture';
import { CaptureCancelled } from '../src/audio/pcmCapture';

const track = () => Object.assign(new EventTarget(), { stop: vi.fn(), readyState: 'live' });
function stream() {
  const audio = track();
  const video = track();
  return {
    audio, video, getTracks: () => [audio, video],
    getVideoTracks: () => [video], getAudioTracks: () => [audio],
  };
}

const addModule = vi.fn(async () => undefined);
const close = vi.fn(async () => undefined);
class Context {
  audioWorklet = { addModule };
  createMediaStreamSource = () => ({ connect: vi.fn() });
  createGain = () => ({ gain: { value: 1 }, connect: vi.fn() });
  close = close;
}
const nodes: Worklet[] = [];
class Worklet {
  constructor() { nodes.push(this); }
  port = Object.assign(new EventTarget(), {
    onmessage: null as null | ((e: { data: ArrayBuffer }) => void),
    postMessage: () => this.port.dispatchEvent(new MessageEvent('message', { data: 'flushed' })),
    close: vi.fn(),
  });
  emit(value: number) { this.port.onmessage?.({ data: new Float32Array([value]).buffer }); }
  connect = vi.fn();
  disconnect = vi.fn();
}

const media = {
  getDisplayMedia: vi.fn(async () => stream()),
  getUserMedia: vi.fn(async () => stream()),
  enumerateDevices: vi.fn(async () => [{ kind: 'audioinput', deviceId: 'second', label: 'Second' }]),
};
const defaults = defaultSettings('win32');
const settings = {
  ...defaults, ui: { ...defaults.ui, lang: 'zh' }, knowledge: { chars: 0 },
  asr: { ...defaults.asr, realtime: { apiKeySet: true } },
  llm: { ...defaults.llm, apiKeySet: true }, audio: { micEnabled: true },
};
const subscribe = () => () => undefined;
const bridge = {
  platform: 'win32', getSettings: async () => settings,
  loadSessions: async () => ({
    sessions: [{ id: 'A', name: 'Test', createdAt: 1, turns: [], segments: [] }], currentId: 'A',
  }),
  getLibrary: async () => ({ resumeName: '', resumeText: '', resumeSource: '', questions: [] }),
  saveSessions: vi.fn(async () => undefined), onAsrEvent: subscribe, onCaptureTrace: subscribe,
  onLlmEvent: subscribe, onShotHotkey: subscribe, onTrayCommand: subscribe, prewarm: vi.fn(),
  asrReplay: async () => ({ ready: { kind: 'ready' } }), captureChannel: vi.fn(),
  captureStarted: vi.fn(), captureStopped: vi.fn(), sendPcm: vi.fn(), providerTest: vi.fn(),
  llmCancel: vi.fn(), llmAsk: vi.fn(),
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  nodes.length = 0;
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  vi.stubGlobal('mc', bridge);
  vi.stubGlobal('navigator', { mediaDevices: media });
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('AudioWorkletNode', Worklet);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (text: string) => [...container.querySelectorAll('button')].find(
  b => b.textContent === text || b.getAttribute('aria-label') === text,
)!;
const click = (text: string) => act(async () => button(text).click());
const tick = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

it('checks both channels independently in Settings without recording or ASR and stops after 15 s', async () => {
  const system = stream(), mic = stream();
  media.getDisplayMedia.mockResolvedValueOnce(system);
  media.getUserMedia.mockResolvedValueOnce(mic);
  await act(async () => root.render(<App />));
  await act(async () => window.__mcOpenSettings?.());
  expect(media.getUserMedia).not.toHaveBeenCalled();
  expect(media.getDisplayMedia).not.toHaveBeenCalled();
  await click('电脑声音 · 开始检测');
  await click('麦克风 · 开始检测');
  expect(system.video.stop).toHaveBeenCalled();
  nodes[0].emit(0);
  nodes[1].emit(0.1);
  await tick(120);
  const meters = container.querySelectorAll('meter');
  expect(meters[0].value).toBe(0);
  expect(meters[1].value).toBeGreaterThan(0);
  expect(container.textContent).toContain('暂无声音');
  expect(container.textContent).toContain('检测正常');
  await tick(15000);
  expect(system.audio.stop).toHaveBeenCalledTimes(1);
  expect(mic.audio.stop).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain('尚未验证');
  expect(bridge.sendPcm).not.toHaveBeenCalled();
  expect(bridge.captureChannel).not.toHaveBeenCalled();
  expect(bridge.captureStarted).not.toHaveBeenCalled();
  expect(bridge.providerTest).not.toHaveBeenCalled();
});

it.each([true, false])('allows skipping audio but still checks the selected plan keys (LLM key %s)', async key => {
  vi.stubGlobal('mcSetup', {
    getSettings: async () => ({ ...settings, llm: { ...settings.llm, apiKeySet: key } }),
    getOnboarding: async () => ({ lastStep: 4, selectedPlan: 'recommended' }),
    getAppInfo: async () => ({ platform: 'win32' }),
  });
  await act(async () => root.render(<OnboardingApp />));
  expect(button('下一步').disabled).toBe(!key);
  expect(media.getUserMedia).not.toHaveBeenCalled();
  expect(media.getDisplayMedia).not.toHaveBeenCalled();
  if (key) {
    await click('下一步');
    expect(container.textContent).toContain('配置完成');
    expect(container.textContent?.match(/尚未验证/g)).toHaveLength(2);
  }
});

it('releases a pending grant on device change and reports denied permission without leaking details', async () => {
  let grant!: (s: ReturnType<typeof stream>) => void;
  const late = stream();
  media.getUserMedia.mockImplementationOnce(() => new Promise(resolve => { grant = resolve; }));
  const render = (id: string) => act(async () => root.render(
    <LocalAudioCheck lang="zh" source="mic" deviceId={id} />,
  ));
  await render('one');
  await click('开始检测');
  await render('two');
  await act(async () => grant(late));
  expect(late.audio.stop).toHaveBeenCalled();
  expect(addModule).not.toHaveBeenCalled();
  expect(media.getUserMedia).toHaveBeenCalledTimes(1);
  media.getUserMedia.mockRejectedValueOnce(new DOMException('private device name', 'NotAllowedError'));
  await click('开始检测');
  expect(container.textContent).toContain('未获授权');
  expect(container.textContent).not.toContain('private device name');
  await click('重新检测');
  const granted = await media.getUserMedia.mock.results[2].value;
  await act(async () => root.render(null));
  expect(granted.audio.stop).toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

it('cleans up failed graph setup and ignores a late permission grant after stop', async () => {
  const first = stream(), second = stream();
  media.getUserMedia.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  addModule.mockRejectedValueOnce(new Error('module failed'));
  const cap = new MicCapture();
  await expect(cap.start(undefined, vi.fn())).rejects.toThrow('module failed');
  expect(first.audio.stop).toHaveBeenCalled();
  expect(close).toHaveBeenCalled();
  const pending = cap.start(undefined, vi.fn());
  await cap.stop();
  await expect(pending).rejects.toBeInstanceOf(CaptureCancelled);
  expect(second.audio.stop).toHaveBeenCalled();
  expect(cap.running).toBe(false);
});

it('ignores mute and only closes the lost channel until a manual restart', async () => {
  const system = stream(), mic = stream();
  media.getDisplayMedia.mockResolvedValueOnce(system);
  media.getUserMedia.mockResolvedValueOnce(mic);
  await act(async () => root.render(<App />));
  await click('▶ 开始');
  await click('🎤麦克风');
  mic.audio.dispatchEvent(new Event('mute'));
  nodes[1].emit(0);
  await tick(3000);
  expect(container.textContent).not.toContain('采集已中断');
  await act(async () => { mic.audio.dispatchEvent(new Event('ended')); });
  expect(container.textContent).toContain('麦克风采集已中断');
  expect(bridge.captureChannel).toHaveBeenLastCalledWith('me', false, 'A');
  expect(bridge.captureStopped).not.toHaveBeenCalled();
  nodes[0].emit(0.5);
  expect(bridge.sendPcm).toHaveBeenLastCalledWith(expect.any(ArrayBuffer), expect.any(Number), 'them', 'A');
  await tick(3000);
  expect(media.getUserMedia).toHaveBeenCalledTimes(1);
  await click('🎤麦克风');
  expect(container.textContent).not.toContain('麦克风采集已中断');
  await act(async () => { system.audio.dispatchEvent(new Event('ended')); });
  expect(container.textContent).toContain('对方声音采集已中断');
  expect(bridge.captureStopped).toHaveBeenCalledWith('A');
  nodes[2].emit(0.5);
  expect(bridge.sendPcm).toHaveBeenLastCalledWith(expect.any(ArrayBuffer), expect.any(Number), 'me', 'A');
  await click('▶ 开始');
  expect(container.textContent).not.toContain('采集已中断');
  expect(bridge.llmAsk).not.toHaveBeenCalled();
  expect(bridge.llmCancel).not.toHaveBeenCalled();
});

it.each([
  ['win32', '🎤麦克风', '🎤录音中'],
  ['darwin', '▶ 开始', '● 停止'],
  ['win32', '🎤麦克风', '笔试'],
  ['darwin', '▶ 开始', '笔试'],
  ['win32', '🎤麦克风', 'unmount'],
])('does not reopen a device when switching %s %s and then choosing %s during flush', async (platform, start, stop) => {
  const setSettings = vi.fn(async (patch) => ({
    ...settings, audio: { ...settings.audio, ...patch.audio }, ui: { ...settings.ui, ...patch.ui },
  }));
  vi.stubGlobal('mc', { ...bridge, platform, setSettings });
  const first = stream();
  media.getUserMedia.mockResolvedValueOnce(first);
  await act(async () => root.render(<App />));
  await click(start);
  const port = nodes[0].port;
  const flush = port.postMessage;
  const hold = vi.fn(() => true);
  port.postMessage = hold;
  const input = container.querySelector<HTMLSelectElement>('select.mic-select')!;
  await act(async () => {
    input.value = 'second';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(hold).toHaveBeenCalledOnce();
  if (stop === 'unmount') await act(async () => root.render(null));
  else await click(stop);
  await act(async () => { flush(); });
  expect(first.audio.stop).toHaveBeenCalledOnce();
  expect(media.getUserMedia).toHaveBeenCalledOnce();
  expect(bridge.captureChannel.mock.calls.filter(([, active]) => active)).toHaveLength(1);
  expect(close).toHaveBeenCalledOnce();
});
