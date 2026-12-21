/* RDev/Weylus GPU remote desktop protocol helpers (MSE fMP4 playback + normalized input). */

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

export interface WeylusClipboardEvent {
  items?: Array<{ mime: string; data: string }>;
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
}: {
  rect: ContentRect;
  videoWidth: number;
  videoHeight: number;
  fit: 'fit' | 'actual';
}): ContentRect {
  if (!videoWidth || !videoHeight || !rect.width || !rect.height) return rect;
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
    return { left: rect.left + (rect.width - width) / 2, top: rect.top, width, height: rect.height };
  }
  const height = rect.width / videoRatio;
  return { left: rect.left, top: rect.top + (rect.height - height) / 2, width: rect.width, height };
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
  }: {
    rect: ContentRect;
    previous: { x: number; y: number };
    eventType: 'pointerdown' | 'pointerup' | 'pointermove' | 'pointercancel';
  },
) {
  const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
  const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height)));
  const diag = Math.max(1, Math.sqrt(rect.width * rect.width + rect.height * rect.height));
  const pressure = event.pressure || (event.buttons ? 0.5 : 0);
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
