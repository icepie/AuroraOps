export interface PreviewTarget {
  id: string;
  visible: boolean;
  focused: boolean;
  width: number;
  height: number;
  fps: number;
}

export interface PreviewAllocation {
  id: string;
  bitrateKbps: number;
  targetFps: number;
  paused: boolean;
}

const MIN_VISIBLE_BASE_KBPS = 100;
const FOCUSED_WEIGHT = 4;
const THUMBNAIL_WEIGHT = 1;

/**
 * Computes the next monotonic 32-bit non-zero request ID (wraps 0xFFFFFFFF -> 1).
 */
export function nextPreviewRequestId(prev: number): number {
  const next = ((prev >>> 0) + 1) >>> 0;
  return next === 0 ? 1 : next;
}

/**
 * Estimates a reasonable per-device demand ceiling in Kbps from target dimensions and FPS.
 * A 320x320@30fps thumbnail caps around 500 Kbps.
 */
export function estimatePreviewDemandKbps(width: number, height: number, fps: number): number {
  if (width <= 0 || height <= 0 || fps <= 0) {
    return 0;
  }
  const pixels = Math.max(1, width) * Math.max(1, height);
  const refPixels = 320 * 320;
  const scale = (pixels / refPixels) * (Math.min(Math.max(fps, 1), 144) / 30);
  const raw = Math.round(500 * Math.pow(scale, 0.75));
  return Math.max(MIN_VISIBLE_BASE_KBPS, Math.min(raw, 25000));
}

/**
 * Allocates a shared total video bandwidth budget across visible multi-device preview targets.
 * - Hidden targets are paused (`targetFps: 0`, `bitrateKbps: 0`).
 * - Visible targets receive a base reservation up to 100 Kbps.
 * - Remaining budget is distributed by priority weight (focused = 4x, thumbnail = 1x),
 *   respecting each device's demand ceiling and redistributing surplus.
 */
export function allocatePreviewBandwidth(
  targets: PreviewTarget[],
  totalBudgetKbps: number,
): PreviewAllocation[] {
  const safeBudget = Math.max(0, Math.floor(totalBudgetKbps));
  const result = new Map<string, PreviewAllocation>();

  const visible = targets.filter((t) => t.visible && t.fps > 0);
  for (const t of targets) {
    if (!t.visible || t.fps <= 0) {
      result.set(t.id, {
        id: t.id,
        bitrateKbps: 0,
        targetFps: 0,
        paused: true,
      });
    }
  }

  if (visible.length === 0) {
    return targets.map((t) => result.get(t.id)!);
  }

  const demands = new Map<string, number>();
  const allocs = new Map<string, number>();
  for (const t of visible) {
    demands.set(t.id, estimatePreviewDemandKbps(t.width, t.height, t.fps));
    allocs.set(t.id, 0);
  }

  // Step 1: Base reservation up to 100 Kbps per visible device.
  const basePerDevice = Math.min(MIN_VISIBLE_BASE_KBPS, Math.floor(safeBudget / visible.length));
  let remaining = safeBudget;
  for (const t of visible) {
    const grant = Math.min(basePerDevice, demands.get(t.id)!);
    allocs.set(t.id, grant);
    remaining -= grant;
  }

  // Step 2: Weighted distribution with water-filling for capped devices.
  for (let round = 0; round < visible.length && remaining > 0; round++) {
    const uncapped = visible.filter((t) => allocs.get(t.id)! < demands.get(t.id)!);
    if (uncapped.length === 0) {
      break;
    }
    const totalWeight = uncapped.reduce(
      (sum, t) => sum + (t.focused ? FOCUSED_WEIGHT : THUMBNAIL_WEIGHT),
      0,
    );
    let distributed = 0;
    for (const t of uncapped) {
      const weight = t.focused ? FOCUSED_WEIGHT : THUMBNAIL_WEIGHT;
      const share = Math.floor((remaining * weight) / totalWeight);
      const room = demands.get(t.id)! - allocs.get(t.id)!;
      const add = Math.min(share, room);
      if (add > 0) {
        allocs.set(t.id, allocs.get(t.id)! + add);
        distributed += add;
      }
    }
    remaining -= distributed;
    if (distributed === 0) {
      break;
    }
  }

  for (const t of visible) {
    result.set(t.id, {
      id: t.id,
      bitrateKbps: allocs.get(t.id)!,
      targetFps: t.fps,
      paused: false,
    });
  }

  return targets.map((t) => result.get(t.id)!);
}
