import { describe, expect, it } from 'vitest';
import {
  allocatePreviewBandwidth,
  estimatePreviewDemandKbps,
  nextPreviewRequestId,
} from '../src/features/ops/previewBandwidth';

describe('previewBandwidth', () => {
  it('wraps 32-bit request IDs while skipping 0', () => {
    expect(nextPreviewRequestId(0)).toBe(1);
    expect(nextPreviewRequestId(41)).toBe(42);
    expect(nextPreviewRequestId(0xffffffff)).toBe(1);
  });

  it('pauses hidden targets and prioritizes focused target over thumbnails', () => {
    const allocations = allocatePreviewBandwidth(
      [
        { id: 'focus', visible: true, focused: true, width: 1920, height: 1080, fps: 30 },
        { id: 'thumb-1', visible: true, focused: false, width: 320, height: 320, fps: 30 },
        { id: 'thumb-2', visible: true, focused: false, width: 320, height: 320, fps: 30 },
        { id: 'hidden', visible: false, focused: false, width: 320, height: 320, fps: 30 },
      ],
      4000,
    );

    const byId = Object.fromEntries(allocations.map((a) => [a.id, a]));
    expect(byId.hidden).toEqual({ id: 'hidden', bitrateKbps: 0, targetFps: 0, paused: true });
    expect(byId['thumb-1'].paused).toBe(false);
    expect(byId['thumb-1'].bitrateKbps).toBe(estimatePreviewDemandKbps(320, 320, 30));
    expect(byId['thumb-2'].bitrateKbps).toBe(500);
    // Surplus from capped 500 Kbps thumbnails flows to the focused 1080p stream.
    expect(byId.focus.bitrateKbps).toBeGreaterThan(2500);
    expect(
      byId.focus.bitrateKbps + byId['thumb-1'].bitrateKbps + byId['thumb-2'].bitrateKbps,
    ).toBeLessThanOrEqual(4000);
  });

  it('splits tiny budgets evenly among visible devices', () => {
    const allocations = allocatePreviewBandwidth(
      [
        { id: 'a', visible: true, focused: false, width: 320, height: 180, fps: 15 },
        { id: 'b', visible: true, focused: false, width: 320, height: 180, fps: 15 },
      ],
      120,
    );
    expect(allocations[0].bitrateKbps).toBe(60);
    expect(allocations[1].bitrateKbps).toBe(60);
  });
});
