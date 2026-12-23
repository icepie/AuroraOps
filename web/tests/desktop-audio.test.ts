import { describe, expect, it } from 'vitest';
import { decodePcm16LeToChannels } from '../src/features/devices/desktop-audio';

describe('desktop-audio', () => {
  it('decodes stereo PCM16LE bytes into normalized Float32 channels', () => {
    // 2 stereo frames: [0, 32767] and [-32768, 16384]
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setInt16(0, 0, true);
    view.setInt16(2, 32767, true);
    view.setInt16(4, -32768, true);
    view.setInt16(6, 16384, true);

    const [left, right] = decodePcm16LeToChannels(new Uint8Array(buf), 2);
    expect(left.length).toBe(2);
    expect(right.length).toBe(2);
    expect(left[0]).toBeCloseTo(0, 4);
    expect(right[0]).toBeCloseTo(1, 4);
    expect(left[1]).toBeCloseTo(-1, 4);
    expect(right[1]).toBeCloseTo(0.5, 2);
  });

  it('decodes mono PCM16LE cleanly', () => {
    const buf = new ArrayBuffer(4);
    const view = new DataView(buf);
    view.setInt16(0, -16384, true);
    view.setInt16(2, 16383, true);
    const channels = decodePcm16LeToChannels(new Uint8Array(buf), 1);
    expect(channels.length).toBe(1);
    expect(channels[0][0]).toBeCloseTo(-0.5, 2);
    expect(channels[0][1]).toBeCloseTo(0.5, 2);
  });
});
