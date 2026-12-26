import { useCallback, useEffect, useRef, useState } from 'react';
import type { CaptureKind } from '../../shared/platform';
import type { UiLang } from '../../shared/protocol';
import { LoopbackCapture } from '../audio/loopbackCapture';
import { MicCapture } from '../audio/micCapture';
import { getSetupDict } from '../onboarding/i18n';

const SILENCE_RMS = 0.004; // about -48 dBFS
const LOUD_WINDOW_MS = 2500;
const CHECK_MS = 15000;

function rmsOf(buf: ArrayBuffer): number {
  const pcm = new Float32Array(buf);
  if (!pcm.length) return 0;
  let sum = 0;
  for (const sample of pcm) sum += sample * sample;
  return Math.sqrt(sum / pcm.length);
}

type Result = 'audioUnverified' | 'stateRunning' | 'stateOk' | 'stateSilent' |
  'stateNoDevice' | 'stateDenied' | 'stateFail' | 'stateEnded';

function failure(error: unknown): Result {
  const name = (error as Error)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'stateDenied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' ||
      /no audio track/i.test(String(error))) return 'stateNoDevice';
  return 'stateFail';
}

/** Only this renderer receives the PCM. No ASR, recording, or provider calls. */
export function LocalAudioCheck({ lang, source, deviceId, onVerified, onReady, showHelp }: {
  lang: UiLang;
  source: CaptureKind | 'mic';
  deviceId: string;
  onVerified?: (ok: boolean) => void;
  onReady?: () => void;
  showHelp?: boolean;
}) {
  const t = getSetupDict(lang).connection;
  const label = source === 'mic' ? t.rowMic : source === 'input' ? t.macDevice : t.rowAudio;
  const [result, setResult] = useState<Result>('audioUnverified');
  const [level, setLevel] = useState(0);
  const [running, setRunning] = useState(false);
  const active = useRef<LoopbackCapture | MicCapture | null>(null);
  const detected = useRef(false);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  const release = useCallback(() => {
    clearInterval(timer.current);
    const cap = active.current;
    active.current = null;
    void cap?.stop();
  }, []);

  // Changing the device invalidates the old result. Never reopen on render.
  useEffect(() => {
    setLevel(0);
    setRunning(false);
    setResult('audioUnverified');
    onVerified?.(false);
    return release;
  }, [deviceId, source, onVerified, release]);

  const stop = () => {
    release();
    setLevel(0);
    setRunning(false);
    setResult(detected.current ? 'stateOk' : 'audioUnverified');
  };

  const start = async () => {
    if (active.current) return;
    const cap = source === 'loopback' ? new LoopbackCapture() : new MicCapture();
    active.current = cap;
    detected.current = false;
    onVerified?.(false);
    setRunning(true);
    setResult('stateRunning');
    let peak = 0;
    let lastLoud = -Infinity;
    const onPcm = (buf: ArrayBuffer) => {
      if (active.current !== cap) return;
      const rms = rmsOf(buf);
      peak = Math.max(peak, rms);
      if (rms > SILENCE_RMS) {
        lastLoud = Date.now();
        if (!detected.current) onVerified?.(true);
        detected.current = true;
      }
    };
    const fail = (reason: Result) => {
      if (active.current !== cap) return;
      stop();
      setResult(reason);
      onVerified?.(false);
    };
    const onEnded = () => fail('stateEnded');
    const deadline = Date.now() + CHECK_MS;
    timer.current = setInterval(() => {
      if (active.current !== cap) return;
      if (Date.now() >= deadline) return stop();
      if (!cap.live) return;
      // Refresh the bar on a -60..0 dBFS scale independently of the PCM rate.
      setLevel(Math.max(0, Math.min(1, (20 * Math.log10(peak) + 60) / 60)));
      peak *= 0.7;
      setResult(Date.now() - lastLoud < LOUD_WINDOW_MS ? 'stateOk' : 'stateSilent');
    }, 120);
    try {
      if (cap instanceof LoopbackCapture) await cap.start(onPcm, onEnded);
      else await cap.start(deviceId || undefined, onPcm, { audioProcessing: source === 'mic', onEnded });
      if (active.current === cap) onReady?.();
    } catch (error) {
      fail(failure(error));
    }
  };

  const action = running ? t.stopTest : result === 'audioUnverified' ? t.startTest : t.retest;
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
        <button type="button" className="btn" aria-label={label + ' · ' + action}
          onClick={() => running ? stop() : void start()}>{action}</button>
        <meter aria-label={label + ' · ' + t.level} value={level} style={{ flex: '1 1 80px' }} />
        <span role="status">{t[result]}</span>
      </div>
      {showHelp && ['stateSilent', 'stateNoDevice', 'stateFail'].includes(result) && (
        <div className="key-tutorial">
          <div className="key-section-title">{t.helpTitle}</div>
          <ol>{t.help.map((hint) => <li key={hint}>{hint}</li>)}</ol>
        </div>
      )}
    </>
  );
}
