/* RDev-aligned interactive Remote Desktop workspace supporting BOTH:
 * 1. Weylus GPU H.264/fMP4 streaming over /admin/opsDevice/desktop/gpu-ws (MSE <video> + full Weylus input/clipboard/encoder/backend controls) for Rust clients;
 * 2. Binary MJPEG <canvas> streaming over /admin/opsDevice/desktop/ws?binary=1 for Go clients & fallback.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Device } from '../../api/contracts';
import { createApiClient } from '../../api/client';
import { buildAdminWSUrl } from '../../api/telemetry';
import { SingleSelect } from '../../components/patterns';
import { Badge, Button, Card, Icon, Input, Tooltip, appToast, cn } from '../../components/ui';
import { useSession } from '../../state/session';
import {
  paintBlobToCanvas,
  parseDesktopBinaryFrame,
  type DesktopFrameMeta,
  type DesktopSource,
} from './desktop-frame';
import {
  attachDesktopMediaSource,
  formatWeylusEncoderStatus,
  gpuKeyMessage,
  gpuPointerMessage,
  gpuVideoContentRect,
  gpuWheelMessage,
  type WeylusClipboardEvent,
  type WeylusInputCapabilities,
  type WeylusRuntimeStatus,
  type WeylusSelectOption,
} from './desktop-weylus';
import { formatRate } from './monitor-primitives';

const request = () => createApiClient(window.location.href);

const SETTINGS_STORAGE_KEY = 'auroraops.desktop.settings.v1';
const DEVICE_SOURCES_STORAGE_KEY = 'auroraops.desktop.device-sources.v1';
const WEYLUS_SOURCES_STORAGE_KEY = 'auroraops.desktop.weylus-sources.v1';

type DesktopState = 'idle' | 'connecting' | 'connected' | 'closed' | 'error';
type DesktopProtocol = 'mjpeg' | 'weylus';
type ResolutionMode = 'auto' | 'manual';
type ViewFitMode = 'fit' | 'actual';

interface DesktopSettings {
  mode: ResolutionMode;
  fps: number;
  quality: number;
  maxWidth: number;
  maxHeight: number;
  control: boolean;
  showCursor: boolean;
  fit: ViewFitMode;
  lowLatency: boolean;
  encoder: string;
  pointerBackend: string;
  keyboardBackend: string;
}

const DEFAULT_SETTINGS: DesktopSettings = {
  mode: 'auto',
  fps: 30,
  quality: 82,
  maxWidth: 0,
  maxHeight: 0,
  control: true,
  showCursor: true,
  fit: 'fit',
  lowLatency: true,
  encoder: 'auto',
  pointerBackend: 'auto',
  keyboardBackend: 'auto',
};

function clampInt(raw: string | number, min: number, max: number, fallback: number): number {
  const n = typeof raw === 'number' ? raw : parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function loadSettings(): DesktopSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<DesktopSettings>;
    return {
      mode: parsed.mode === 'manual' ? 'manual' : 'auto',
      fps: clampInt(parsed.fps ?? 30, 1, 60, 30),
      quality: clampInt(parsed.quality ?? 82, 20, 95, 82),
      maxWidth: clampInt(parsed.maxWidth ?? 0, 0, 7680, 0),
      maxHeight: clampInt(parsed.maxHeight ?? 0, 0, 4320, 0),
      control: parsed.control !== false,
      showCursor: parsed.showCursor !== false,
      fit: parsed.fit === 'actual' ? 'actual' : 'fit',
      lowLatency: parsed.lowLatency !== false,
      encoder: typeof parsed.encoder === 'string' && parsed.encoder ? parsed.encoder : 'auto',
      pointerBackend:
        typeof parsed.pointerBackend === 'string' && parsed.pointerBackend
          ? parsed.pointerBackend
          : 'auto',
      keyboardBackend:
        typeof parsed.keyboardBackend === 'string' && parsed.keyboardBackend
          ? parsed.keyboardBackend
          : 'auto',
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function saveSettings(next: DesktopSettings) {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

function loadStringMap(key: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

function saveStringMap(key: string, map: Record<string, string>) {
  try {
    window.localStorage.setItem(key, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

function InlineSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      className={cn(
        'inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap select-none text-xs text-foreground',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border border-transparent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          checked ? 'bg-primary' : 'bg-input',
        )}
      >
        <span
          className={cn(
            'pointer-events-none block size-3 rounded-full bg-background shadow-xs transition-transform',
            checked ? 'translate-x-3' : 'translate-x-0.5',
          )}
        />
      </button>
      <span>{label}</span>
    </label>
  );
}

const SPECIAL_KEYS: {
  label: string;
  keys: { key: string; code: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean }[];
}[] = [
  {
    label: 'Ctrl+Alt+Del',
    keys: [
      { key: 'Control', code: 'ControlLeft', ctrlKey: true },
      { key: 'Alt', code: 'AltLeft', ctrlKey: true, altKey: true },
      { key: 'Delete', code: 'Delete', ctrlKey: true, altKey: true },
    ],
  },
  {
    label: 'Alt+Tab',
    keys: [
      { key: 'Alt', code: 'AltLeft', altKey: true },
      { key: 'Tab', code: 'Tab', altKey: true },
    ],
  },
  {
    label: 'Win',
    keys: [{ key: 'Meta', code: 'MetaLeft', metaKey: true }],
  },
  {
    label: 'Esc',
    keys: [{ key: 'Escape', code: 'Escape' }],
  },
];

function withAutoOption(options: WeylusSelectOption[] | undefined): WeylusSelectOption[] {
  const filtered = (options || []).filter((o) => o && o.value && o.value !== 'auto');
  return [{ value: 'auto', label: '自动' }, ...filtered];
}

export function DesktopWorkspace({
  device,
  online,
}: {
  device: Device;
  online: boolean;
}) {
  const { session } = useSession();
  const token = session?.token ?? '';
  const wsRef = useRef<WebSocket | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const paintingRef = useRef(false);
  const pendingBlobRef = useRef<Blob | null>(null);

  // Weylus MSE playback refs
  const mediaSourceRef = useRef<MediaSource | null>(null);
  const sourceBufferRef = useRef<SourceBuffer | null>(null);
  const mediaCleanupRef = useRef<(() => void) | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const videoQueueRef = useRef<ArrayBuffer[]>([]);
  const prevPointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const [protocol, setProtocol] = useState<DesktopProtocol>('mjpeg');
  const protocolRef = useRef<DesktopProtocol>('mjpeg');
  protocolRef.current = protocol;

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<DesktopSettings>(() => loadSettings());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const [deviceSources, setDeviceSources] = useState<Record<string, string>>(() =>
    loadStringMap(DEVICE_SOURCES_STORAGE_KEY),
  );
  const [weylusSourceMemory, setWeylusSourceMemory] = useState<Record<string, string>>(() =>
    loadStringMap(WEYLUS_SOURCES_STORAGE_KEY),
  );

  const [fpsDraft, setFpsDraft] = useState(() => String(loadSettings().fps));
  const [qualityDraft, setQualityDraft] = useState(() => String(loadSettings().quality));
  const [maxWidthDraft, setMaxWidthDraft] = useState(() => String(loadSettings().maxWidth));
  const [maxHeightDraft, setMaxHeightDraft] = useState(() => String(loadSettings().maxHeight));

  const deviceSourceKey = String(device.id);
  const selectedSource = deviceSources[deviceSourceKey] ?? '';

  // Weylus runtime states
  const [weylusSources, setWeylusSources] = useState<string[]>([]);
  const [weylusSourceIdx, setWeylusSourceIdx] = useState<string>('');
  const [weylusEncoders, setWeylusEncoders] = useState<WeylusSelectOption[]>([
    { value: 'auto', label: '自动' },
  ]);
  const [weylusPointerOpts, setWeylusPointerOpts] = useState<WeylusSelectOption[]>([
    { value: 'auto', label: '自动' },
  ]);
  const [weylusKeyboardOpts, setWeylusKeyboardOpts] = useState<WeylusSelectOption[]>([
    { value: 'auto', label: '自动' },
  ]);
  const [weylusRuntime, setWeylusRuntime] = useState<WeylusRuntimeStatus | null>(null);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  const [state, setState] = useState<DesktopState>('idle');
  const [disconnected, setDisconnected] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [hasFrame, setHasFrame] = useState(false);
  const [meta, setMeta] = useState<DesktopFrameMeta | null>(null);
  const [sources, setSources] = useState<DesktopSource[]>([]);
  const [fpsDisplay, setFpsDisplay] = useState(0);
  const [bpsDisplay, setBpsDisplay] = useState(0);
  const [connectSeq, setConnectSeq] = useState(0);
  const [stageWidth, setStageWidth] = useState(1920);
  const [stageHeight, setStageHeight] = useState(1080);

  const frameCountRef = useRef(0);
  const frameBytesRef = useRef(0);
  const lastMoveSentRef = useRef(0);
  const metaRef = useRef<DesktopFrameMeta | null>(null);

  const updateSettings = useCallback((patch: Partial<DesktopSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const updateDeviceSource = useCallback(
    (source: string) => {
      const key = String(device.id);
      setDeviceSources((prev) => {
        const next = { ...prev, ...loadStringMap(DEVICE_SOURCES_STORAGE_KEY) };
        if (source) next[key] = source;
        else delete next[key];
        saveStringMap(DEVICE_SOURCES_STORAGE_KEY, next);
        return next;
      });
    },
    [device.id],
  );

  const updateWeylusSource = useCallback(
    (idx: string, name?: string) => {
      setWeylusSourceIdx(idx);
      const key = String(device.id);
      const storedVal = name?.trim() || idx;
      if (storedVal) {
        setWeylusSourceMemory((prev) => {
          const next = { ...prev, ...loadStringMap(WEYLUS_SOURCES_STORAGE_KEY), [key]: storedVal };
          saveStringMap(WEYLUS_SOURCES_STORAGE_KEY, next);
          return next;
        });
      }
    },
    [device.id],
  );

  const closeWeylusVideo = useCallback(() => {
    mediaCleanupRef.current?.();
    mediaCleanupRef.current = null;
    sourceBufferRef.current = null;
    mediaSourceRef.current = null;
    videoQueueRef.current = [];
    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
      } catch {
        /* ignore */
      }
      video.removeAttribute('src');
      if ('srcObject' in video) {
        try {
          video.srcObject = null;
        } catch {
          /* ignore */
        }
      }
      try {
        video.load();
      } catch {
        /* ignore */
      }
    }
    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
    }
  }, []);

  const flushWeylusBuffer = useCallback(() => {
    const sb = sourceBufferRef.current;
    const ms = mediaSourceRef.current;
    if (!sb || !ms || ms.readyState !== 'open' || sb.updating) return;
    if (videoQueueRef.current.length > 0) {
      const next = videoQueueRef.current.shift()!;
      try {
        sb.appendBuffer(next);
      } catch {
        videoQueueRef.current = [];
      }
      return;
    }
    const video = videoRef.current;
    if (!video || sb.buffered.length === 0) return;
    const start = sb.buffered.start(0);
    const removeUntil = video.currentTime - 10;
    if (removeUntil - start > 20) {
      try {
        sb.remove(start, removeUntil);
      } catch {
        /* ignore */
      }
    }
  }, []);

  const startWeylusMedia = useCallback(() => {
    const win = window as unknown as { ManagedMediaSource?: typeof MediaSource };
    const MS = win.ManagedMediaSource || window.MediaSource;
    if (!MS) {
      setErrorMsg('当前浏览器不支持 MediaSource (MSE) H.264 播放');
      return;
    }
    closeWeylusVideo();
    const ms = new MS();
    mediaSourceRef.current = ms;
    const video = videoRef.current;
    if (video) {
      if (win.ManagedMediaSource && ms instanceof win.ManagedMediaSource) {
        try {
          (video as HTMLVideoElement & { disableRemotePlayback?: boolean }).disableRemotePlayback =
            true;
          video.srcObject = ms as unknown as MediaProvider;
        } catch {
          const url = URL.createObjectURL(ms);
          videoUrlRef.current = url;
          video.src = url;
        }
      } else {
        const url = URL.createObjectURL(ms);
        videoUrlRef.current = url;
        video.src = url;
      }
      void video.play().catch(() => {
        /* autoplay policy fallback: video is muted */
      });
    }
    mediaCleanupRef.current = attachDesktopMediaSource(ms, {
      current: () => mediaSourceRef.current === ms,
      supported: (mime) => MS.isTypeSupported(mime),
      ready: (buffer) => {
        sourceBufferRef.current = buffer;
      },
      update: flushWeylusBuffer,
      error: (cause) => {
        setErrorMsg(cause instanceof Error ? cause.message : 'Weylus H.264 解码初始化失败');
      },
    });
  }, [closeWeylusVideo, flushWeylusBuffer]);

  /* Clear ephemeral session state when switching to a different device */
  useEffect(() => {
    closeWeylusVideo();
    setDisconnected(false);
    setErrorMsg('');
    setHasFrame(false);
    setMeta(null);
    metaRef.current = null;
    setSources([]);
    setWeylusSources([]);
    setWeylusSourceIdx('');
    setWeylusRuntime(null);
    setVideoDims({ w: 0, h: 0 });
  }, [device.id, closeWeylusVideo]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setFpsDisplay(frameCountRef.current);
      setBpsDisplay(frameBytesRef.current);
      frameCountRef.current = 0;
      frameBytesRef.current = 0;
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let timer: number | undefined;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const bw = Math.round((w * dpr) / 160) * 160;
        const bh = Math.round((Math.max(h, 720) * dpr) / 90) * 90;
        setStageWidth(clampInt(bw, 1280, 3840, 1920));
        setStageHeight(clampInt(bh, 720, 2160, 1080));
      }
    };
    measure();
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, 300);
    });
    ro.observe(el);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  const effectiveBounds = useMemo(() => {
    if (settings.mode === 'manual') {
      return {
        maxWidth: settings.maxWidth || 1920,
        maxHeight: settings.maxHeight || 1080,
      };
    }
    return { maxWidth: stageWidth, maxHeight: stageHeight };
  }, [settings.mode, settings.maxWidth, settings.maxHeight, stageWidth, stageHeight]);

  const latestStreamConfigRef = useRef({
    fps: settings.fps,
    quality: settings.quality,
    maxWidth: effectiveBounds.maxWidth,
    maxHeight: effectiveBounds.maxHeight,
    source: selectedSource,
    weylusMemory: weylusSourceMemory[deviceSourceKey] ?? '',
  });
  latestStreamConfigRef.current = {
    fps: settings.fps,
    quality: settings.quality,
    maxWidth: effectiveBounds.maxWidth,
    maxHeight: effectiveBounds.maxHeight,
    source: selectedSource,
    weylusMemory: weylusSourceMemory[deviceSourceKey] ?? '',
  };

  const sendWeylusConfig = useCallback(
    (sourceIdxOverride?: string) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN || protocolRef.current !== 'weylus') return;
      const idxRaw = sourceIdxOverride ?? weylusSourceIdx;
      if (idxRaw === '') return;
      const s = settingsRef.current;
      ws.send(
        JSON.stringify({
          Config: {
            capturable_id: Number(idxRaw),
            capture_cursor: s.showCursor,
            max_width: effectiveBounds.maxWidth,
            max_height: effectiveBounds.maxHeight,
            client_name: 'auroraops-browser',
            frame_rate: s.fps,
            encoder: s.encoder || 'auto',
            pointer_backend: s.pointerBackend || 'auto',
            keyboard_backend: s.keyboardBackend || 'auto',
          },
        }),
      );
      ws.send(JSON.stringify('ResumeVideo'));
    },
    [weylusSourceIdx, effectiveBounds.maxWidth, effectiveBounds.maxHeight],
  );

  /* Live reconfigure over open WebSocket without tearing down the session */
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (protocol === 'weylus') {
      sendWeylusConfig();
      return;
    }
    ws.send(
      JSON.stringify({
        type: 'config',
        fps: settings.fps,
        quality: settings.quality,
        maxWidth: effectiveBounds.maxWidth,
        maxHeight: settings.mode === 'manual' ? settings.maxHeight : 0,
        source: selectedSource,
      }),
    );
  }, [
    protocol,
    settings.fps,
    settings.quality,
    settings.mode,
    settings.maxHeight,
    settings.showCursor,
    settings.encoder,
    settings.pointerBackend,
    settings.keyboardBackend,
    effectiveBounds.maxWidth,
    effectiveBounds.maxHeight,
    selectedSource,
    weylusSourceIdx,
    sendWeylusConfig,
  ]);

  const controlling =
    state === 'connected' && settings.control && (protocol === 'weylus' || !meta?.viewOnly);

  const sendRaw = useCallback((payload: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const sendInput = useCallback(
    (payload: unknown) => {
      if (!settingsRef.current.control) return;
      if (protocolRef.current !== 'weylus' && metaRef.current?.viewOnly) return;
      sendRaw(payload);
    },
    [sendRaw],
  );

  const releaseAllKeys = useCallback(() => {
    if (protocolRef.current === 'weylus') {
      sendRaw('ReleaseKeyboard');
    } else {
      sendRaw({ type: 'release_all' });
    }
  }, [sendRaw]);

  useEffect(() => {
    const onBlur = () => releaseAllKeys();
    const onVis = () => {
      if (document.visibilityState === 'hidden') releaseAllKeys();
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [releaseAllKeys]);

  useEffect(() => {
    if (!settings.control) releaseAllKeys();
  }, [settings.control, releaseAllKeys]);

  const sendSpecialKeyCombo = (combo: (typeof SPECIAL_KEYS)[number]) => {
    if (!controlling) return;
    if (protocol === 'weylus') {
      for (const k of combo.keys) {
        sendInput(gpuKeyMessage(k, 'down'));
      }
      window.setTimeout(() => {
        for (let i = combo.keys.length - 1; i >= 0; i--) {
          sendInput(gpuKeyMessage(combo.keys[i], 'up'));
        }
      }, 35);
    } else {
      for (const k of combo.keys) {
        sendInput({ type: 'key_down', ...k });
      }
      window.setTimeout(() => {
        for (let i = combo.keys.length - 1; i >= 0; i--) {
          sendInput({ type: 'key_up', ...combo.keys[i] });
        }
      }, 35);
    }
    stageRef.current?.focus();
  };

  const handleClipboardPush = async () => {
    if (!navigator.clipboard?.readText) {
      appToast.warning('当前浏览器环境不支持读取本地剪贴板（需 HTTPS 或 localhost）');
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        appToast.message('本地剪贴板为空');
        return;
      }
      if (protocol === 'weylus') {
        sendRaw({ SetClipboard: { items: [], text } });
        appToast.success('已发送本地剪贴板到远程设备');
      } else {
        sendRaw({ type: 'clipboard', action: 'write', text });
      }
    } catch {
      appToast.warning('无法读取本地剪贴板，请确认已授予浏览器剪贴板权限');
    }
  };

  const handleClipboardPull = () => {
    if (protocol === 'weylus') {
      sendRaw('GetClipboard');
    } else {
      sendRaw({ type: 'clipboard', action: 'read' });
    }
  };

  const mapPointerCoords = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } | null => {
      const canvas = canvasRef.current;
      const curMeta = metaRef.current;
      if (!canvas || !curMeta || curMeta.sourceWidth <= 0 || curMeta.sourceHeight <= 0) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      return {
        x: Math.round(rx * curMeta.sourceWidth),
        y: Math.round(ry * curMeta.sourceHeight),
      };
    },
    [],
  );

  const schedulePaint = useCallback((blob: Blob) => {
    pendingBlobRef.current = blob;
    if (paintingRef.current) return;
    const drain = async () => {
      paintingRef.current = true;
      try {
        while (pendingBlobRef.current) {
          const next = pendingBlobRef.current;
          pendingBlobRef.current = null;
          const canvas = canvasRef.current;
          if (canvas) {
            await paintBlobToCanvas(canvas, next);
          }
        }
      } catch {
        /* ignore decode errors */
      } finally {
        paintingRef.current = false;
      }
    };
    void drain();
  }, []);

  useEffect(() => {
    if (!token || !device.id || disconnected) return;
    let cancelled = false;
    setState('connecting');
    setErrorMsg('');

    request()<{
      sessionId: string;
      desktopProtocol?: DesktopProtocol;
      gpuWsPath?: string;
    }>('/opsDevice/desktop/create', {
      token,
      method: 'POST',
      body: { deviceId: device.id },
    })
      .then((created) => {
        if (cancelled) return;
        const useWeylus = created.desktopProtocol === 'weylus' && Boolean(created.gpuWsPath);
        setProtocol(useWeylus ? 'weylus' : 'mjpeg');
        protocolRef.current = useWeylus ? 'weylus' : 'mjpeg';

        if (useWeylus) {
          const wsUrl = buildAdminWSUrl('/opsDevice/desktop/gpu-ws', {
            sessionId: created.sessionId,
          });
          const ws = new WebSocket(wsUrl);
          ws.binaryType = 'arraybuffer';
          wsRef.current = ws;

          ws.addEventListener('open', () => {
            ws.send(JSON.stringify({ type: 'auth', token }));
            ws.send(JSON.stringify('GetCapturableList'));
            if (!cancelled) setState('connected');
          });

          ws.addEventListener('message', (event) => {
            if (cancelled || wsRef.current !== ws) return;
            if (event.data instanceof ArrayBuffer) {
              frameCountRef.current += 1;
              frameBytesRef.current += event.data.byteLength;
              if (videoQueueRef.current.length > 30) {
                videoQueueRef.current.splice(0, videoQueueRef.current.length - 30);
              }
              videoQueueRef.current.push(event.data);
              flushWeylusBuffer();
              setHasFrame((prev) => (prev ? prev : true));
              const video = videoRef.current;
              if (video && video.seekable.length > 0) {
                const end = video.seekable.end(video.seekable.length - 1);
                if (Number.isFinite(end)) {
                  const keep = settingsRef.current.lowLatency ? 0.15 : 0.75;
                  if (end - video.currentTime > keep + 0.75) {
                    video.currentTime = end - keep;
                  }
                }
              }
              return;
            }
            if (typeof event.data !== 'string') return;
            try {
              const msg = JSON.parse(event.data) as
                | string
                | {
                    CapturableList?: string[];
                    EncoderCapabilities?: { options?: WeylusSelectOption[] };
                    InputCapabilities?: WeylusInputCapabilities;
                    ClipboardContent?: WeylusClipboardEvent;
                    RuntimeStatus?: WeylusRuntimeStatus;
                    ConfigError?: string;
                    Error?: string;
                  };
              if (msg === 'NewVideo') {
                startWeylusMedia();
              } else if (msg === 'ConfigOk') {
                setErrorMsg('');
                setState('connected');
              } else if (typeof msg === 'object' && msg !== null) {
                if (Array.isArray(msg.CapturableList)) {
                  const list = msg.CapturableList;
                  setWeylusSources(list);
                  if (list.length === 0) {
                    setErrorMsg('目标设备当前没有可用的桌面显示源');
                    return;
                  }
                  const remembered = latestStreamConfigRef.current.weylusMemory;
                  let idx = 0;
                  if (remembered) {
                    const byName = list.indexOf(remembered);
                    if (byName >= 0) {
                      idx = byName;
                    } else if (
                      String(Number(remembered)) === remembered &&
                      list[Number(remembered)] !== undefined
                    ) {
                      idx = Number(remembered);
                    }
                  } else {
                    const gdi = list.findIndex((n) => /\(GDI\)/.test(n));
                    if (gdi >= 0) idx = gdi;
                  }
                  const idxStr = String(idx);
                  setWeylusSourceIdx(idxStr);
                  // Send initial Weylus Config immediately upon receiving CapturableList.
                  const s = settingsRef.current;
                  const cfg = latestStreamConfigRef.current;
                  ws.send(
                    JSON.stringify({
                      Config: {
                        capturable_id: idx,
                        capture_cursor: s.showCursor,
                        max_width: cfg.maxWidth,
                        max_height: cfg.maxHeight,
                        client_name: 'auroraops-browser',
                        frame_rate: s.fps,
                        encoder: s.encoder || 'auto',
                        pointer_backend: s.pointerBackend || 'auto',
                        keyboard_backend: s.keyboardBackend || 'auto',
                      },
                    }),
                  );
                  ws.send(JSON.stringify('ResumeVideo'));
                } else if (msg.EncoderCapabilities) {
                  setWeylusEncoders(withAutoOption(msg.EncoderCapabilities.options));
                } else if (msg.InputCapabilities) {
                  setWeylusPointerOpts(
                    withAutoOption(
                      msg.InputCapabilities.pointerOptions || msg.InputCapabilities.options,
                    ),
                  );
                  setWeylusKeyboardOpts(
                    withAutoOption(
                      msg.InputCapabilities.keyboardOptions || msg.InputCapabilities.options,
                    ),
                  );
                } else if (msg.RuntimeStatus) {
                  setWeylusRuntime((prev) => ({ ...prev, ...msg.RuntimeStatus }));
                } else if (msg.ClipboardContent) {
                  const text = msg.ClipboardContent.text || '';
                  if (text) {
                    if (navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(text).then(
                        () => appToast.success('已获取远程剪贴板并复制到本地'),
                        () => appToast.message(`远程剪贴板内容：${text.slice(0, 80)}`),
                      );
                    } else {
                      appToast.message(`远程剪贴板内容：${text.slice(0, 80)}`);
                    }
                  } else {
                    appToast.message('远程剪贴板为空');
                  }
                } else if (msg.ConfigError) {
                  setErrorMsg(msg.ConfigError);
                } else if (msg.Error) {
                  setErrorMsg(msg.Error);
                }
              }
            } catch {
              /* ignore */
            }
          });

          ws.addEventListener('close', () => {
            if (!cancelled && wsRef.current === ws) {
              wsRef.current = null;
              setState((prev) => (prev === 'error' ? prev : 'closed'));
            }
          });

          ws.addEventListener('error', () => {
            if (!cancelled) {
              setState('error');
              setErrorMsg('Weylus 远程桌面连接异常中断。');
            }
          });
          return;
        }

        // Fallback MJPEG binary WebSocket (client-go or non-Weylus build)
        const cfg = latestStreamConfigRef.current;
        const query: Record<string, string> = {
          sessionId: created.sessionId,
          fps: String(cfg.fps),
          quality: String(cfg.quality),
          maxWidth: String(cfg.maxWidth),
          maxHeight: String(settingsRef.current.mode === 'manual' ? cfg.maxHeight : 0),
          binary: '1',
        };
        if (cfg.source) query.source = cfg.source;

        const wsUrl = buildAdminWSUrl('/opsDevice/desktop/ws', query);
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.addEventListener('open', () => {
          ws.send(JSON.stringify({ type: 'auth', token }));
          if (!cancelled) setState('connected');
        });

        ws.addEventListener('message', (event) => {
          if (cancelled) return;
          if (event.data instanceof ArrayBuffer) {
            const parsed = parseDesktopBinaryFrame(event.data);
            if (!parsed) return;
            frameCountRef.current += 1;
            frameBytesRef.current += parsed.byteLength;
            if (parsed.meta) {
              const prev = metaRef.current;
              metaRef.current = parsed.meta;
              if (
                !prev ||
                prev.width !== parsed.meta.width ||
                prev.height !== parsed.meta.height ||
                prev.sourceWidth !== parsed.meta.sourceWidth ||
                prev.sourceHeight !== parsed.meta.sourceHeight ||
                prev.viewOnly !== parsed.meta.viewOnly ||
                prev.inputBackend !== parsed.meta.inputBackend ||
                prev.source !== parsed.meta.source
              ) {
                setMeta(parsed.meta);
              }
              if (Array.isArray(parsed.meta.sources) && parsed.meta.sources.length > 0) {
                setSources(parsed.meta.sources);
              }
            }
            setHasFrame((prev) => (prev ? prev : true));
            setState((prev) => (prev === 'connected' ? prev : 'connected'));
            schedulePaint(parsed.jpegBlob);
            return;
          }
          if (typeof event.data !== 'string') return;
          try {
            const msg = JSON.parse(event.data) as {
              type?: string;
              online?: boolean;
              meta?: DesktopFrameMeta;
              data?: string;
              error?: string;
              payload?: { action?: string; ok?: boolean; text?: string; error?: string };
            };
            if (msg.type === 'ready') {
              if (msg.online === false) {
                setState('error');
                setErrorMsg('目标设备当前未建立在线控制通道，请确认客户端运行正常。');
              }
            } else if (msg.type === 'frame' && msg.data) {
              frameCountRef.current += 1;
              frameBytesRef.current += Math.round((msg.data.length * 3) / 4);
              if (msg.meta) {
                metaRef.current = msg.meta;
                setMeta(msg.meta);
                if (Array.isArray(msg.meta.sources) && msg.meta.sources.length > 0) {
                  setSources(msg.meta.sources);
                }
              }
              const raw = atob(msg.data);
              const arr = new Uint8Array(raw.length);
              for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
              setHasFrame(true);
              setState('connected');
              schedulePaint(new Blob([arr], { type: 'image/jpeg' }));
            } else if (msg.type === 'clipboard' && msg.payload) {
              if (msg.payload.action === 'write') {
                if (msg.payload.ok) appToast.success('已同步本地剪贴板到远程设备');
                else appToast.error(msg.payload.error || '写入远程剪贴板失败');
              } else if (msg.payload.action === 'read') {
                if (msg.payload.ok && typeof msg.payload.text === 'string') {
                  if (navigator.clipboard?.writeText) {
                    void navigator.clipboard.writeText(msg.payload.text).then(
                      () => appToast.success('已获取远程剪贴板并复制到本地'),
                      () => appToast.message(`远程剪贴板内容：${msg.payload?.text?.slice(0, 80)}`),
                    );
                  } else {
                    appToast.message(`远程剪贴板内容：${msg.payload.text.slice(0, 80)}`);
                  }
                } else {
                  appToast.error(msg.payload.error || '读取远程剪贴板失败');
                }
              }
            } else if (msg.type === 'closed') {
              setState('closed');
              if (msg.error) setErrorMsg(msg.error);
            }
          } catch {
            /* ignore */
          }
        });

        ws.addEventListener('close', () => {
          if (!cancelled && wsRef.current === ws) {
            wsRef.current = null;
            setState((prev) => (prev === 'error' ? prev : 'closed'));
          }
        });

        ws.addEventListener('error', () => {
          if (!cancelled) {
            setState('error');
            setErrorMsg('远程桌面连接异常中断。');
          }
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setState('error');
          setErrorMsg(err instanceof Error ? err.message : '无法建立远程桌面会话');
        }
      });

    return () => {
      cancelled = true;
      closeWeylusVideo();
      try {
        wsRef.current?.close();
      } catch {
        /* ignore */
      }
      wsRef.current = null;
    };
  }, [
    token,
    device.id,
    disconnected,
    connectSeq,
    schedulePaint,
    startWeylusMedia,
    flushWeylusBuffer,
    closeWeylusVideo,
  ]);

  const handleScreenshot = () => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `${device.name || `device-${device.id}`}-${stamp}.jpg`;
    if (protocol === 'weylus') {
      const video = videoRef.current;
      if (!video || !hasFrame || video.videoWidth === 0 || video.videoHeight === 0) {
        appToast.warning('当前尚无画面可截图');
        return;
      }
      const offscreen = document.createElement('canvas');
      offscreen.width = video.videoWidth;
      offscreen.height = video.videoHeight;
      const ctx = offscreen.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, offscreen.width, offscreen.height);
      const a = document.createElement('a');
      a.href = offscreen.toDataURL('image/jpeg', 0.92);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      appToast.success('已保存远程桌面截图');
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas || !hasFrame || canvas.width === 0) {
      appToast.warning('当前尚无画面可截图');
      return;
    }
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/jpeg', 0.92);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    appToast.success('已保存远程桌面截图');
  };

  const handleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.();
    } else {
      void el.requestFullscreen?.();
    }
  };

  const sourceSelectOptions = useMemo(() => {
    if (protocol === 'weylus') {
      return weylusSources.map((name, idx) => ({ value: String(idx), label: name }));
    }
    const base = [{ value: '', label: '自动（主显示器）' }];
    let hasSelected = selectedSource === '';
    for (const s of sources) {
      if (s.id === selectedSource) hasSelected = true;
      const dims = s.width && s.height ? ` (${s.width}×${s.height})` : '';
      const primary = s.primary ? ' · 主屏' : '';
      base.push({
        value: s.id,
        label: `${s.name || s.id}${dims}${primary}`,
      });
    }
    if (!hasSelected && selectedSource) {
      base.push({
        value: selectedSource,
        label: `${selectedSource}（已记住）`,
      });
    }
    return base;
  }, [protocol, weylusSources, sources, selectedSource]);

  const statusTone =
    state === 'connected'
      ? 'positive'
      : state === 'connecting'
        ? 'info'
        : state === 'error'
          ? 'destructive'
          : 'neutral';
  const statusLabel =
    state === 'connected'
      ? '已连接'
      : state === 'connecting'
        ? '连接中…'
        : state === 'error'
          ? '连接异常'
          : '已断开';

  const streamInfo = useMemo(() => {
    if (protocol === 'weylus') {
      const parts: string[] = ['WEYLUS H.264'];
      if (videoDims.w > 0 && videoDims.h > 0) parts.push(`${videoDims.w}×${videoDims.h}`);
      if (weylusRuntime?.captureBackend) parts.push(`采集: ${weylusRuntime.captureBackend}`);
      const enc = formatWeylusEncoderStatus(weylusRuntime);
      if (enc) parts.push(enc);
      if (weylusRuntime?.pointerBackend) parts.push(`输入: ${weylusRuntime.pointerBackend}`);
      return parts.join(' · ');
    }
    if (!meta) return '';
    return [
      `${meta.sourceWidth}×${meta.sourceHeight}${
        meta.width !== meta.sourceWidth ? ` → ${meta.width}×${meta.height}` : ''
      }`,
      `${meta.format.toUpperCase()} · BIN`,
      meta.viewOnly ? '仅查看' : meta.inputBackend ? `输入：${meta.inputBackend}` : '键鼠可用',
    ].join(' · ');
  }, [protocol, videoDims, weylusRuntime, meta]);

  const frameLine = state === 'connected' ? `${fpsDisplay} fps · ${formatRate(bpsDisplay)}` : '';

  const sendWeylusPointer = (
    e: React.PointerEvent<HTMLVideoElement>,
    eventType: 'pointerdown' | 'pointerup' | 'pointermove' | 'pointercancel',
  ) => {
    const video = videoRef.current;
    if (!video || !controlling) return;
    const contentRect = gpuVideoContentRect({
      rect: video.getBoundingClientRect(),
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      fit: settings.fit,
    });
    const msg = gpuPointerMessage(e.nativeEvent, {
      rect: contentRect,
      previous: prevPointerRef.current,
      eventType,
    });
    prevPointerRef.current = { x: e.clientX, y: e.clientY };
    sendInput(msg);
  };

  return (
    <Card
      className="flex h-[calc(100vh-14.5rem)] min-h-[500px] flex-col overflow-hidden"
      data-desktop-workspace=""
      data-desktop-protocol={protocol}
    >
      {/* Row 1: RDev Primary Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam bg-sidebar px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge dot tone={statusTone}>
            {statusLabel}
          </Badge>
          <span className="font-medium text-foreground">
            {device.name} (#{device.id})
          </span>
          {protocol === 'weylus' && state === 'connected' && (
            <Badge pill tone="info">
              Weylus H.264
            </Badge>
          )}
          {protocol !== 'weylus' && meta?.viewOnly && (
            <Badge pill tone="warning">
              仅查看（设备未开放输入权限）
            </Badge>
          )}
          {!online && (
            <Badge pill tone="warning">
              设备离线
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            kind={settingsOpen ? 'secondary' : 'quiet'}
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((v) => !v)}
          >
            <Icon name="settings" size={14} />
            <span>控制选项</span>
          </Button>
          <Tooltip label="将本地剪贴板文本发送到远程设备">
            <Button
              kind="quiet"
              disabled={state !== 'connected'}
              onClick={() => void handleClipboardPush()}
            >
              <Icon name="export" size={14} />
              <span>发送剪贴板</span>
            </Button>
          </Tooltip>
          <Tooltip label="读取远程设备剪贴板文本到本地">
            <Button kind="quiet" disabled={state !== 'connected'} onClick={handleClipboardPull}>
              <Icon name="copy" size={14} />
              <span>读取剪贴板</span>
            </Button>
          </Tooltip>
          <Tooltip label="保存当前画面截图">
            <Button kind="quiet" disabled={!hasFrame} onClick={handleScreenshot}>
              <Icon name="download" size={14} />
              <span>截图</span>
            </Button>
          </Tooltip>
          <Button kind="quiet" onClick={handleFullscreen}>
            全屏
          </Button>
          {state === 'connected' || state === 'connecting' ? (
            <Button
              kind="quiet"
              onClick={() => {
                releaseAllKeys();
                setDisconnected(true);
                closeWeylusVideo();
                try {
                  wsRef.current?.close();
                } catch {
                  /* ignore */
                }
                setState('closed');
              }}
            >
              断开
            </Button>
          ) : null}
          <Button
            onClick={() => {
              setDisconnected(false);
              setConnectSeq((s) => s + 1);
            }}
          >
            <Icon name="refresh" size={14} />
            <span>{disconnected ? '连接' : '重连'}</span>
          </Button>
        </div>
      </div>

      {/* Row 2: RDev Collapsible Control & Quality Options Panel */}
      {settingsOpen && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border-seam bg-background px-3.5 py-2.5 text-xs">
          {sourceSelectOptions.length > 0 && (
            <SingleSelect
              label="显示源"
              layout="inline"
              size="compact"
              value={protocol === 'weylus' ? weylusSourceIdx : selectedSource}
              options={sourceSelectOptions}
              onValueChange={(val) => {
                if (protocol === 'weylus') {
                  updateWeylusSource(val, weylusSources[Number(val)]);
                } else {
                  updateDeviceSource(val);
                }
              }}
            />
          )}

          {protocol === 'weylus' && (
            <>
              <SingleSelect
                label="编码器"
                layout="inline"
                size="compact"
                value={settings.encoder}
                options={weylusEncoders}
                onValueChange={(encoder) => updateSettings({ encoder })}
              />
              {weylusPointerOpts.length > 1 && (
                <SingleSelect
                  label="指针后端"
                  layout="inline"
                  size="compact"
                  value={settings.pointerBackend}
                  options={weylusPointerOpts}
                  onValueChange={(pointerBackend) => updateSettings({ pointerBackend })}
                />
              )}
              {weylusKeyboardOpts.length > 1 && (
                <SingleSelect
                  label="键盘后端"
                  layout="inline"
                  size="compact"
                  value={settings.keyboardBackend}
                  options={weylusKeyboardOpts}
                  onValueChange={(keyboardBackend) => updateSettings({ keyboardBackend })}
                />
              )}
            </>
          )}

          <SingleSelect
            label="分辨率"
            layout="inline"
            size="compact"
            value={settings.mode}
            options={[
              { value: 'auto', label: '自适应' },
              { value: 'manual', label: '手动' },
            ]}
            onValueChange={(mode) => updateSettings({ mode })}
          />

          <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
            <span>帧率</span>
            <Input
              type="number"
              min={1}
              max={60}
              value={fpsDraft}
              onChange={(e) => setFpsDraft(e.target.value)}
              onBlur={() => {
                const clamped = clampInt(fpsDraft, 1, 60, settings.fps);
                setFpsDraft(String(clamped));
                if (clamped !== settings.fps) updateSettings({ fps: clamped });
              }}
              className="h-7 w-16 px-2 text-xs tabular-nums"
            />
          </label>

          {protocol !== 'weylus' && (
            <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
              <span>画质</span>
              <Input
                type="number"
                min={20}
                max={95}
                value={qualityDraft}
                onChange={(e) => setQualityDraft(e.target.value)}
                onBlur={() => {
                  const clamped = clampInt(qualityDraft, 20, 95, settings.quality);
                  setQualityDraft(String(clamped));
                  if (clamped !== settings.quality) updateSettings({ quality: clamped });
                }}
                className="h-7 w-16 px-2 text-xs tabular-nums"
              />
            </label>
          )}

          <fieldset
            disabled={settings.mode !== 'manual'}
            className={cn(
              'm-0 flex flex-wrap items-center gap-3 border-0 p-0',
              settings.mode !== 'manual' && 'opacity-45',
            )}
          >
            <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
              <span>最大宽</span>
              <Input
                type="number"
                min={0}
                max={7680}
                placeholder="0"
                value={maxWidthDraft}
                onChange={(e) => setMaxWidthDraft(e.target.value)}
                onBlur={() => {
                  const clamped = clampInt(maxWidthDraft, 0, 7680, settings.maxWidth);
                  setMaxWidthDraft(String(clamped));
                  if (clamped !== settings.maxWidth) updateSettings({ maxWidth: clamped });
                }}
                className="h-7 w-20 px-2 text-xs tabular-nums"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
              <span>最大高</span>
              <Input
                type="number"
                min={0}
                max={4320}
                placeholder="0"
                value={maxHeightDraft}
                onChange={(e) => setMaxHeightDraft(e.target.value)}
                onBlur={() => {
                  const clamped = clampInt(maxHeightDraft, 0, 4320, settings.maxHeight);
                  setMaxHeightDraft(String(clamped));
                  if (clamped !== settings.maxHeight) updateSettings({ maxHeight: clamped });
                }}
                className="h-7 w-20 px-2 text-xs tabular-nums"
              />
            </label>
          </fieldset>

          <SingleSelect
            label="视图"
            layout="inline"
            size="compact"
            value={settings.fit}
            options={[
              { value: 'fit', label: '适应窗口' },
              { value: 'actual', label: '实际大小 1:1' },
            ]}
            onValueChange={(fit) => updateSettings({ fit })}
          />

          <InlineSwitch
            label="键鼠控制"
            checked={settings.control && (protocol === 'weylus' || !meta?.viewOnly)}
            disabled={protocol !== 'weylus' && Boolean(meta?.viewOnly)}
            onChange={(control) => updateSettings({ control })}
          />

          <InlineSwitch
            label="显示光标"
            checked={settings.showCursor}
            onChange={(showCursor) => updateSettings({ showCursor })}
          />

          {protocol === 'weylus' && (
            <InlineSwitch
              label="低延迟"
              checked={settings.lowLatency}
              onChange={(lowLatency) => updateSettings({ lowLatency })}
            />
          )}

          <div className="flex flex-wrap items-center gap-1 border-l border-border-seam pl-3">
            <span className="mr-1 text-muted-foreground">组合键</span>
            {SPECIAL_KEYS.map((combo) => (
              <Button
                key={combo.label}
                kind="quiet"
                disabled={!controlling}
                onClick={() => sendSpecialKeyCombo(combo)}
                className="h-7 px-2 font-mono text-2xs"
              >
                {combo.label}
              </Button>
            ))}
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="border-b border-border-seam bg-surface-destructive px-3.5 py-2 text-xs text-destructive-text">
          {errorMsg}
        </div>
      )}

      {/* Stage: Weylus <video> (MSE H.264) OR MJPEG <canvas> */}
      <div
        ref={stageRef}
        tabIndex={0}
        aria-label="远程桌面画布"
        onBlur={releaseAllKeys}
        onKeyDown={(e) => {
          if (!controlling) return;
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          if (protocol === 'weylus') {
            sendInput(gpuKeyMessage(e.nativeEvent, e.repeat ? 'repeat' : 'down'));
          } else {
            sendInput({
              type: 'key_down',
              key: e.key,
              code: e.code,
              ctrlKey: e.ctrlKey,
              altKey: e.altKey,
              shiftKey: e.shiftKey,
              metaKey: e.metaKey,
            });
          }
        }}
        onKeyUp={(e) => {
          if (!controlling) return;
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          if (protocol === 'weylus') {
            sendInput(gpuKeyMessage(e.nativeEvent, 'up'));
          } else {
            sendInput({
              type: 'key_up',
              key: e.key,
              code: e.code,
              ctrlKey: e.ctrlKey,
              altKey: e.altKey,
              shiftKey: e.shiftKey,
              metaKey: e.metaKey,
            });
          }
        }}
        className={cn(
          'relative flex min-h-0 flex-1 select-none overflow-auto bg-surface-recessed p-2 sm:p-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          settings.fit === 'actual' ? 'items-start justify-start' : 'items-center justify-center',
        )}
      >
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth && v.videoHeight) {
              setVideoDims({ w: v.videoWidth, h: v.videoHeight });
            }
          }}
          onResize={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth && v.videoHeight) {
              setVideoDims({ w: v.videoWidth, h: v.videoHeight });
            }
          }}
          onContextMenu={(e) => e.preventDefault()}
          onPointerMove={(e) => {
            const now = performance.now();
            if (now - lastMoveSentRef.current < 16) return;
            lastMoveSentRef.current = now;
            sendWeylusPointer(e, 'pointermove');
          }}
          onPointerDown={(e) => {
            stageRef.current?.focus();
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              /* ignore */
            }
            sendWeylusPointer(e, 'pointerdown');
          }}
          onPointerUp={(e) => {
            try {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              /* ignore */
            }
            sendWeylusPointer(e, 'pointerup');
          }}
          onPointerCancel={(e) => sendWeylusPointer(e, 'pointercancel')}
          onWheel={(e) => {
            if (!controlling) return;
            e.preventDefault();
            sendInput(gpuWheelMessage(e.deltaX, e.deltaY));
          }}
          className={cn(
            'rounded-lg border border-border-seam bg-black touch-none',
            (protocol !== 'weylus' || !hasFrame) && 'hidden',
            settings.fit === 'fit' ? 'max-h-full max-w-full object-contain' : 'max-w-none',
            controlling ? (settings.showCursor ? 'cursor-crosshair' : 'cursor-none') : 'cursor-default',
          )}
        />

        <canvas
          ref={canvasRef}
          onContextMenu={(e) => e.preventDefault()}
          onPointerMove={(e) => {
            const now = performance.now();
            if (now - lastMoveSentRef.current < 20) return;
            const pt = mapPointerCoords(e.clientX, e.clientY);
            if (!pt) return;
            lastMoveSentRef.current = now;
            sendInput({ type: 'mouse_move', x: pt.x, y: pt.y });
          }}
          onPointerDown={(e) => {
            stageRef.current?.focus();
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              /* ignore */
            }
            const pt = mapPointerCoords(e.clientX, e.clientY);
            if (!pt) return;
            sendInput({ type: 'mouse_down', x: pt.x, y: pt.y, button: e.button });
          }}
          onPointerUp={(e) => {
            try {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              /* ignore */
            }
            const pt = mapPointerCoords(e.clientX, e.clientY);
            if (!pt) return;
            sendInput({ type: 'mouse_up', x: pt.x, y: pt.y, button: e.button });
          }}
          onWheel={(e) => {
            if (!controlling) return;
            e.preventDefault();
            const pt = mapPointerCoords(e.clientX, e.clientY);
            if (!pt) return;
            sendInput({
              type: 'wheel',
              x: pt.x,
              y: pt.y,
              deltaX: Math.round(e.deltaX),
              deltaY: Math.round(e.deltaY),
            });
          }}
          className={cn(
            'rounded-lg border border-border-seam bg-black',
            (protocol === 'weylus' || !hasFrame) && 'hidden',
            settings.fit === 'fit' ? 'max-h-full max-w-full object-contain' : 'max-w-none',
            controlling ? (settings.showCursor ? 'cursor-crosshair' : 'cursor-none') : 'cursor-default',
          )}
        />

        {!hasFrame && (
          <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
            <Icon name="device" size={28} className="opacity-60" />
            <span>
              {state === 'connecting'
                ? '正在建立远程桌面通道并等待首帧画面…'
                : errorMsg ||
                  (disconnected
                    ? '已主动断开连接，点击右上角「连接」重新接入。'
                    : '暂无画面输出，请确认设备在线并已登录桌面会话。')}
            </span>
          </div>
        )}
      </div>

      {/* Row 3: RDev DesktopSessionBar */}
      {(controlling || streamInfo || frameLine) && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border-seam bg-sidebar px-3.5 py-1.5 text-xs text-muted-foreground">
          {controlling && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-timeline-accent/40 bg-timeline-accent/10 px-2 py-0.5 text-timeline-accent">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-timeline-accent" />
              正在控制中
              <button
                type="button"
                onClick={() => updateSettings({ control: false })}
                className="cursor-pointer rounded underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                释放控制
              </button>
            </span>
          )}
          {streamInfo && (
            <span className="min-w-0 truncate font-mono text-2xs" title={streamInfo}>
              {streamInfo}
            </span>
          )}
          {frameLine && (
            <span className="ml-auto shrink-0 font-mono text-2xs tabular-nums">{frameLine}</span>
          )}
        </div>
      )}
    </Card>
  );
}
