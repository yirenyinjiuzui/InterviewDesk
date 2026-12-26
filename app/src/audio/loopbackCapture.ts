import { PcmCapture } from './pcmCapture';

/**
 * System-audio loopback capture via getDisplayMedia. The main process's
 * setDisplayMediaRequestHandler answers with { audio: 'loopback' }, so this
 * captures the system mix without any native module (PLAN §4.2).
 */
export class LoopbackCapture extends PcmCapture {
  start(onPcm: (pcm: ArrayBuffer, captureTs: number) => void, onEnded?: () => void): Promise<void> {
    return this.open(
      () => navigator.mediaDevices.getDisplayMedia({ audio: true, video: true }),
      onPcm,
      onEnded,
    );
  }
}
