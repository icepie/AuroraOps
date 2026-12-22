/* RDev/Weylus GPU remote desktop protocol helpers (MSE fMP4 playback + normalized input + clipboard). */

export interface WeylusSelectOption {
  value: string;
  label: string;
}

export interface WeylusRuntimeStatus {
  captureBackend?: string;
  encoderBackend?: string;
  inputBackend?: string;
  pointerBackend?: string;
  keyboardBackend?: string;
}

export interface WeylusInputCapabilities {
  options?: WeylusSelectOption[];
  pointerOptions?: WeylusSelectOption[];
  keyboardOptions?: WeylusSelectOption[];
}

export interface ClipCaps {
  supported?: boolean;
  read?: boolean;
  write?: boolean;
  formats?: string[];
  maxBytes?: number;
}

export interface ClipItem {
  mime: string;
  data: string;
}

export interface WeylusClipboardEvent {
  items?: ClipItem[];
  text?: string;
}

export interface WeylusClientConfig {
  capturable_id: number;
  capture_cursor: boolean;
  max_width: number;
  max_height: number;
  client_name?: string;
  frame_rate: number;
  encoder?: string;
  pointer_backend?: string;
  keyboard_backend?: string;
}

export function desktopEncoderAcceleration(
  backend?: string,
): 'hardware' | 'software' | 'unknown' | null {
  if (!backend) return null;
  const normalized = backend.toLowerCase().replace(/[-_ ]/g, '');
  if (
    [
      'nvenc',
      'vaapi',
      'h264nvenc',
      'h264vaapi',
      'h264vaapi/drmprime',
      'mediafoundation',
      'h264mf',
      'videotoolbox',
      'h264videotoolbox',
      'vulkanvideo',
      'h264vulkan',
    ].includes(normalized)
  ) {
    return 'hardware';
  }
  if (['cpu', 'processor', 'jpeg', 'mjpeg', 'libx264', 'x264'].includes(normalized)) {
    return 'software';
  }
  return 'unknown';
}

export function formatWeylusEncoderStatus(status?: WeylusRuntimeStatus | null): string {
  const backend = status?.encoderBackend?.trim() || '';
  if (
    !backend ||
    ['未启动', '等待视频流', '重启中', '初始化失败', 'zero-copy降级'].includes(backend)
  ) {
    return '';
  }
  const kind = desktopEncoderAcceleration(backend);
  if (kind === 'hardware') return `硬件编码: ${backend}`;
  if (kind === 'software') return `软件编码: ${backend}`;
  return `编码器: ${backend}`;
}

/**
 * Own the MediaSource listeners as one stream lifetime. Browser media events
 * may arrive after a socket/video has been replaced; never let them bind the
 * new stream. (Ported directly from RDev `web/ui/lib/desktop-media.ts`.)
 */
export function attachDesktopMediaSource(
  source: MediaSource,
  {
    current,
    supported,
    ready,
    update,
    error,
  }: {
    current: () => boolean;
    supported: (mime: string) => boolean;
    ready: (buffer: SourceBuffer) => void;
    update: () => void;
    error: (cause: unknown) => void;
  },
): () => void {
  let disposed = false;
  let buffer: SourceBuffer | null = null;
  const ownsStream = () => !disposed && current();
  const onUpdate = () => {
    if (ownsStream()) update();
  };
  const onOpen = () => {
    if (!ownsStream() || source.readyState !== 'open') return;
    try {
      const preferred = 'video/mp4; codecs="avc1.4D403D"';
      buffer = source.addSourceBuffer(supported(preferred) ? preferred : 'video/mp4');
      try {
        buffer.mode = 'sequence';
      } catch {
        /* optional browser mode */
      }
      buffer.addEventListener('updateend', onUpdate);
      ready(buffer);
      onUpdate();
    } catch (cause) {
      if (ownsStream()) error(cause);
    }
  };
  source.addEventListener('sourceopen', onOpen, { once: true });
  return () => {
    disposed = true;
    source.removeEventListener('sourceopen', onOpen);
    buffer?.removeEventListener('updateend', onUpdate);
    buffer = null;
  };
}

function gpuPointerBits(button: number): number {
  if (button === 0) return 1;
  if (button === 2) return 2;
  if (button === 1) return 4;
  if (button === 3) return 8;
  if (button === 4) return 16;
  if (button === 5) return 32;
  return 0;
}

export interface ContentRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Compute the painted video content rectangle inside an element so object-fit
 * letterboxing does not skew normalized 0..1 Weylus pointer coordinates.
 */
export function gpuVideoContentRect({
  rect,
  videoWidth,
  videoHeight,
  fit,
  stretch = false,
}: {
  rect: ContentRect;
  videoWidth: number;
  videoHeight: number;
  fit: 'fit' | 'actual';
  stretch?: boolean;
}): ContentRect {
  if (!videoWidth || !videoHeight || !rect.width || !rect.height || stretch) return rect;
  if (fit === 'actual') {
    return {
      left: rect.left + (rect.width - videoWidth) / 2,
      top: rect.top + (rect.height - videoHeight) / 2,
      width: videoWidth,
      height: videoHeight,
    };
  }
  const containerRatio = rect.width / rect.height;
  const videoRatio = videoWidth / videoHeight;
  if (containerRatio > videoRatio) {
    const width = rect.height * videoRatio;
    return {
      left: rect.left + (rect.width - width) / 2,
      top: rect.top,
      width,
      height: rect.height,
    };
  }
  const height = rect.width / videoRatio;
  return {
    left: rect.left,
    top: rect.top + (rect.height - height) / 2,
    width: rect.width,
    height,
  };
}

/**
 * GPU sessions support native (0×0 when scale <= 0) or scaled viewer dimensions
 * up to 15360×8640 (matching RDev `gpuDesktopMaxVideoSize`).
 */
export function gpuDesktopMaxVideoSize({
  scale,
  ratio,
  viewer,
  viewportWidth,
  viewportHeight,
}: {
  scale: number;
  ratio: number;
  viewer?: { clientWidth?: number; clientHeight?: number } | null;
  viewportWidth: number;
  viewportHeight: number;
}): { width: number; height: number } {
  if (!Number.isFinite(scale) || scale <= 0) return { width: 0, height: 0 };
  const bounded = Math.max(0.1, Math.min(4, scale));
  const dpr = Math.min(Math.max(1, ratio || 1), 3);
  return {
    width: Math.max(
      160,
      Math.min(
        15360,
        Math.round(bounded * Math.max(1, viewer?.clientWidth || viewportWidth || 1920) * dpr),
      ),
    ),
    height: Math.max(
      120,
      Math.min(
        8640,
        Math.round(bounded * Math.max(1, viewer?.clientHeight || viewportHeight || 1080) * dpr),
      ),
    ),
  };
}

export function gpuPointerTypes({
  enableMouse,
  enablePen,
  enableTouch,
}: {
  enableMouse: boolean;
  enablePen: boolean;
  enableTouch: boolean;
}): string[] {
  const types: string[] = [];
  if (enableMouse) types.push('mouse');
  if (enablePen) types.push('pen');
  if (enableTouch) types.push('touch');
  return types;
}

export function gpuPointerMessage(
  event: {
    clientX: number;
    clientY: number;
    pointerId: number;
    timeStamp: number;
    isPrimary: boolean;
    pointerType?: string;
    button: number;
    buttons: number;
    movementX?: number;
    movementY?: number;
    pressure?: number;
    tiltX?: number;
    tiltY?: number;
    twist?: number;
    width?: number;
    height?: number;
  },
  {
    rect,
    previous,
    eventType,
    minPressure = 0,
    point,
  }: {
    rect: ContentRect;
    previous: { x: number; y: number };
    eventType:
      | 'pointerdown'
      | 'pointerup'
      | 'pointermove'
      | 'pointercancel'
      | 'pointerover'
      | 'pointerenter'
      | 'pointerleave'
      | 'pointerout';
    minPressure?: number;
    point?: { x: number; y: number };
  },
) {
  const x = Math.max(
    0,
    Math.min(1, point?.x ?? (event.clientX - rect.left) / Math.max(1, rect.width)),
  );
  const y = Math.max(
    0,
    Math.min(1, point?.y ?? (event.clientY - rect.top) / Math.max(1, rect.height)),
  );
  const diag = Math.max(1, Math.sqrt(rect.width * rect.width + rect.height * rect.height));
  const rawPressure = event.pressure || (event.buttons ? 0.5 : 0);
  const pressure = Math.max(rawPressure, Number.isFinite(minPressure) ? minPressure : 0);
  return {
    PointerEvent: {
      event_type: eventType,
      pointer_id: event.pointerId,
      timestamp: Math.round(event.timeStamp * 1000),
      is_primary: event.isPrimary,
      pointer_type: event.pointerType || 'mouse',
      button: gpuPointerBits(event.button),
      buttons: event.buttons,
      x,
      y,
      movement_x: Math.round(event.movementX || event.clientX - previous.x),
      movement_y: Math.round(event.movementY || event.clientY - previous.y),
      pressure,
      tilt_x: event.tiltX || 0,
      tilt_y: event.tiltY || 0,
      twist: event.twist || 0,
      width: (event.width || 1) / diag,
      height: (event.height || 1) / diag,
    },
  };
}

export function gpuWheelMessage(deltaX: number, deltaY: number) {
  return {
    WheelEvent: {
      dx: Math.round(deltaX),
      dy: Math.round(deltaY),
    },
  };
}

/**
 * RDev-compatible WheelEvent encoder (applies deltaMode scale, inverts dy for
 * Weylus wheel direction, and includes microsecond timestamp).
 */
export function gpuWheelEventMessage(event: {
  deltaX: number;
  deltaY: number;
  deltaMode?: number;
  timeStamp?: number;
}) {
  let scale = 1;
  if (event.deltaMode === 1) scale = 10;
  else if (event.deltaMode === 2) scale = 1000;
  return {
    WheelEvent: {
      dx: Math.round(scale * event.deltaX),
      dy: -Math.round(scale * event.deltaY),
      timestamp: Math.round((event.timeStamp || 0) * 1000),
    },
  };
}

export function gpuKeyMessage(
  event: {
    code: string;
    key: string;
    location?: number;
    altKey?: boolean;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    metaKey?: boolean;
  },
  eventType: 'down' | 'up' | 'repeat',
) {
  return {
    KeyboardEvent: {
      event_type: eventType,
      code: event.code,
      key: event.key,
      location: event.location ?? 0,
      alt: Boolean(event.altKey),
      ctrl: Boolean(event.ctrlKey),
      shift: Boolean(event.shiftKey),
      meta: Boolean(event.metaKey),
    },
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function normalizeClipboardItems(event: WeylusClipboardEvent): ClipItem[] {
  const items =
    Array.isArray(event?.items) && event.items.length
      ? event.items
      : event?.text
        ? [{ mime: 'text/plain', data: bytesToBase64(new TextEncoder().encode(event.text)) }]
        : [];
  return items.map((item) => ({
    mime: String(item.mime || '').split(';', 1)[0].toLowerCase(),
    data: item.data || '',
  }));
}

export function clipboardFingerprint(items: ClipItem[]): string {
  return items
    .map((item) => `${item.mime}:${item.data}`)
    .sort()
    .join('|');
}
