/**
 * Low-latency one-way remote PCM16LE audio player backed by WebAudio API.
 * Decodes base64-encoded interleaved signed 16-bit little-endian PCM chunks
 * and schedules gapless playback with drift/jitter protection.
 */

export interface DesktopAudioChunkMeta {
  format?: string;
  sampleRate?: number;
  channels?: number;
  ts?: number;
}

const MAX_DRIFT_SECONDS = 0.25;

/**
 * Decodes interleaved PCM16LE bytes into per-channel Float32Array samples in [-1, 1].
 */
export function decodePcm16LeToChannels(
  bytes: Uint8Array,
  channels: number,
): Float32Array[] {
  const safeChannels = channels === 1 ? 1 : 2;
  const bytesPerFrame = safeChannels * 2;
  const frameCount = Math.floor(bytes.byteLength / bytesPerFrame);
  const out = Array.from({ length: safeChannels }, () => new Float32Array(frameCount));
  const view = new DataView(bytes.buffer, bytes.byteOffset, frameCount * bytesPerFrame);

  for (let frame = 0; frame < frameCount; frame++) {
    for (let ch = 0; ch < safeChannels; ch++) {
      const sample = view.getInt16((frame * safeChannels + ch) * 2, true);
      out[ch][frame] = sample < 0 ? sample / 32768 : sample / 32767;
    }
  }
  return out;
}

export class DesktopAudioPlayer {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private nextPlayTime = 0;
  private muted = true;

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.gainNode) {
      this.gainNode.gain.value = muted ? 0 : 1;
    }
    if (!muted && this.ctx?.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  enqueueBase64Chunk(base64Data: string, meta?: DesktopAudioChunkMeta): void {
    if (this.muted || !base64Data) return;
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const sampleRate = meta?.sampleRate && meta.sampleRate >= 8000 ? meta.sampleRate : 48000;
    const channels = meta?.channels === 1 ? 1 : 2;

    if (!this.ctx) {
      this.ctx = new AudioCtx({ sampleRate });
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.muted ? 0 : 1;
      this.gainNode.connect(this.ctx.destination);
      this.nextPlayTime = this.ctx.currentTime + 0.04;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    const binary = atob(base64Data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const channelData = decodePcm16LeToChannels(bytes, channels);
    const frameCount = channelData[0]?.length ?? 0;
    if (frameCount === 0) return;

    const audioBuffer = this.ctx.createBuffer(channels, frameCount, sampleRate);
    for (let ch = 0; ch < channels; ch++) {
      audioBuffer.getChannelData(ch).set(channelData[ch]);
    }

    const now = this.ctx.currentTime;
    if (this.nextPlayTime < now || this.nextPlayTime - now > MAX_DRIFT_SECONDS) {
      this.nextPlayTime = now + 0.04;
    }

    const source = this.ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.gainNode!);
    source.start(this.nextPlayTime);
    this.nextPlayTime += audioBuffer.duration;
  }

  close(): void {
    this.muted = true;
    this.nextPlayTime = 0;
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.gainNode = null;
    }
  }
}
