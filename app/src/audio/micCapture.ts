import { PcmCapture } from './pcmCapture';

/**
 * Standard audio-input capture. Used for the user's microphone and, on
 * platforms without Electron loopback, for the other-party channel (including
 * virtual inputs such as BlackHole). Feeds the same 16 kHz PCM worklet.
 */
export class MicCapture extends PcmCapture {
  start(
    deviceId: string | undefined,
    onPcm: (pcm: ArrayBuffer, captureTs: number) => void,
    options: { audioProcessing?: boolean; onEnded?: () => void } = {},
  ): Promise<void> {
    const processing = options.audioProcessing ?? true;
    const constraints: MediaStreamConstraints = {
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        echoCancellation: processing,
        noiseSuppression: processing,
        autoGainControl: processing,
      },
    };
    return this.open(() => navigator.mediaDevices.getUserMedia(constraints), onPcm, options.onEnded);
  }
}

/** List available microphones (label populated only after a getUserMedia grant). */
export async function listMics(): Promise<{ deviceId: string; label: string }[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d) => ({ deviceId: d.deviceId, label: d.label })); // '' → caller renders its default-mic label
}
