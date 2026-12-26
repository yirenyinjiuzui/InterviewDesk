import { flushPcmNode } from './flushPcmNode';

type Session = {
  stream?: MediaStream;
  ctx?: AudioContext;
  node?: AudioWorkletNode;
  unlisten?: () => void;
  stopping?: Promise<void>;
};

/** Permission or the worklet finished loading after the caller stopped. */
export class CaptureCancelled extends Error {}

/** One 16 kHz graph per channel. Device loss and normal stop share teardown. */
export abstract class PcmCapture {
  private active?: Session;

  get running(): boolean {
    return !!this.active;
  }

  get live(): boolean {
    return !!this.active?.node && !this.active.stopping;
  }

  protected async open(
    request: () => Promise<MediaStream>,
    onPcm: (pcm: ArrayBuffer, captureTs: number) => void,
    onEnded?: () => void,
  ): Promise<void> {
    if (this.active) return;
    const session: Session = {};
    this.active = session;
    try {
      const stream = await request();
      if (this.active !== session || session.stopping) {
        for (const track of stream.getTracks()) track.stop();
        throw new CaptureCancelled();
      }
      session.stream = stream;
      // getDisplayMedia requires video. Only monitor the audio track for loss.
      for (const track of stream.getVideoTracks()) track.stop();
      const [audio] = stream.getAudioTracks();
      if (!audio || audio.readyState === 'ended') throw new Error('no audio track');

      const ended = () => {
        if (this.active === session && !session.stopping) void this.stop().then(onEnded);
      };
      audio.addEventListener('ended', ended);
      session.unlisten = () => audio.removeEventListener('ended', ended);

      const ctx = new AudioContext({ sampleRate: 16000 });
      session.ctx = ctx;
      await ctx.audioWorklet.addModule('pcm-worklet.js');
      if (this.active !== session || session.stopping) throw new CaptureCancelled();
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'pcm-worklet');
      session.node = node;
      node.port.onmessage = ({ data }) => {
        if (data instanceof ArrayBuffer) onPcm(data, Date.now());
      };
      // Keep the node pulled without echoing either channel.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      source.connect(node);
      node.connect(mute);
      mute.connect(ctx.destination);
    } catch (error) {
      if (this.active !== session || session.stopping) throw new CaptureCancelled();
      await this.stop();
      throw error;
    }
  }

  async stop(): Promise<void> {
    const session = this.active;
    if (!session) return;
    if (session.stopping) return session.stopping;
    session.unlisten?.();
    session.stopping = this.release(session);
    await session.stopping;
    this.active = undefined;
  }

  private async release({ stream, node, ctx }: Session): Promise<void> {
    if (node) {
      await flushPcmNode(node).catch(() => undefined);
      node.port.onmessage = null;
      node.port.close();
      node.disconnect();
    }
    for (const track of stream?.getAudioTracks() ?? []) track.stop();
    await ctx?.close().catch(() => undefined);
  }
}
