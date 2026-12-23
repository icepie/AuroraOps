/**
 * Remote cursor presentation state machine.
 *
 * Separates host cursor rendering into:
 * - `separate`: browser draws a crisp local cursor (zero-latency feel)
 * - `embedded`: host already composited cursor into video frame (hide local cursor to prevent double cursor)
 * - `hidden`: host intentionally hid cursor (e.g. typing or touch input), with heartbeat timeout recovery
 */

export type CursorRenderMode = 'separate' | 'embedded' | 'hidden' | 'unknown';

export type CursorHiddenReason = 'unspecified' | 'system_hidden' | 'no_pointing_device';

export interface RemoteCursorState {
  renderMode: CursorRenderMode;
  shape: string;
  visible: boolean;
  x?: number;
  y?: number;
  hotspotX?: number;
  hotspotY?: number;
  hiddenReason?: CursorHiddenReason;
}

const CURSOR_STATE_TIMEOUT_MS = 1500; // Three 500ms heartbeats
const MAX_CURSOR_IMAGE_EDGE = 64;

const ALLOWED_CSS_CURSORS = new Set([
  'default',
  'pointer',
  'text',
  'move',
  'wait',
  'progress',
  'crosshair',
  'grab',
  'grabbing',
  'ew-resize',
  'ns-resize',
  'nesw-resize',
  'nwse-resize',
  'not-allowed',
  'help',
  'cell',
  'copy',
  'alias',
  'none',
]);

/**
 * Computes source pixels per logical unit for a custom RGBA cursor bitmap by
 * inspecting its non-transparent bounding box (preventing huge transparent
 * margins from shrinking the visible pointer).
 */
export function computeCursorPixelsPerLogicalUnit(
  rgba: Uint8Array,
  width: number,
  height: number,
  visibleEdge = 24,
): number {
  if (width <= 0 || height <= 0 || visibleEdge <= 0) {
    return 1;
  }
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = rgba[(y * width + x) * 4 + 3] ?? 0;
      if (alpha === 0) continue;
      if (x < left) left = x;
      if (y < top) top = y;
      if (x + 1 > right) right = x + 1;
      if (y + 1 > bottom) bottom = y + 1;
    }
  }

  const canvasEdge = Math.max(width, height);
  const paintedEdge = right > left ? Math.max(right - left, bottom - top) : canvasEdge;
  return Math.max(paintedEdge / visibleEdge, canvasEdge / MAX_CURSOR_IMAGE_EDGE);
}

export class DesktopCursorPresenter {
  private staleAt = 0;
  private sampleUnavailable = false;
  private renderMode: CursorRenderMode = 'unknown';
  private hiddenReason: CursorHiddenReason = 'unspecified';
  private heldShape = 'default';
  private lastVisibleShape = 'default';
  private macLocatorAllowed = false;

  observe(state: RemoteCursorState, now = Date.now()): void {
    if (state.renderMode === 'unknown') {
      if (!this.sampleUnavailable) {
        this.staleAt = now + CURSOR_STATE_TIMEOUT_MS;
      }
      this.sampleUnavailable = true;
      return;
    }
    this.sampleUnavailable = false;
    this.staleAt = now + CURSOR_STATE_TIMEOUT_MS;
    this.renderMode = state.renderMode;
    this.hiddenReason =
      state.renderMode === 'hidden' ? (state.hiddenReason ?? 'unspecified') : 'unspecified';

    const separate = state.renderMode === 'separate' && state.visible;
    const normalizedShape = ALLOWED_CSS_CURSORS.has(state.shape) ? state.shape : 'default';

    if (separate) {
      this.macLocatorAllowed = normalizedShape !== 'none';
      this.heldShape = normalizedShape;
      if (normalizedShape !== 'none') {
        this.lastVisibleShape = normalizedShape;
      }
    } else {
      if (this.hiddenReason !== 'system_hidden') {
        this.macLocatorAllowed = false;
      }
      this.heldShape = 'none';
    }
  }

  /**
   * Resolves the CSS cursor string to apply on the remote viewport.
   * Returns `'none'` when the host already embedded the cursor or hid it.
   */
  resolveCssCursor(now = Date.now(), remotePlatform: 'windows' | 'linux' | 'macos' = 'linux'): string {
    if (this.staleAt === 0 || now > this.staleAt) {
      return 'default';
    }
    if (this.renderMode === 'embedded') {
      return 'none';
    }
    if (
      remotePlatform === 'macos' &&
      this.renderMode === 'hidden' &&
      this.hiddenReason === 'system_hidden' &&
      this.macLocatorAllowed
    ) {
      return this.lastVisibleShape;
    }
    return this.heldShape;
  }

  /**
   * Returns true when the browser should suppress its own local cursor
   * (either host embedded the cursor in video or explicitly hid it).
   */
  shouldHideLocalCursor(now = Date.now(), remotePlatform: 'windows' | 'linux' | 'macos' = 'linux'): boolean {
    return this.resolveCssCursor(now, remotePlatform) === 'none';
  }
}
