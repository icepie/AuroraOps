/* Remote desktop session and common controls for Airhand, RDev/Weylus and MJPEG. */
import type { AirhandAudioStatus } from './airhand/AirhandCanvas';
import { AirhandControls } from './protocols/AirhandControls';
import { DesktopFullscreenBar } from './protocols/DesktopFullscreenBar';
import {
  DesktopScaleControl,
  DesktopSvgIcon,
  type DesktopScaleMode,
} from './protocols/DesktopZoomControl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Device } from '../../api/contracts';
import { createApiClient } from '../../api/client';
import { batchDevicePower } from '../../api/operations';
import { buildAdminWSUrl } from '../../api/telemetry';
import { SingleSelect } from '../../components/patterns';
import { Badge, Button, Card, Icon, Input, Tooltip, appToast, cn } from '../../components/ui';
import { useSession } from '../../state/session';
import { useDesktopClipboard } from './desktop-clipboard';
import {
  ClipboardFileOfferManager,
  ClipboardReceiptGuard,
  type ClipboardFileEntry,
  type ClipboardFileOffer,
} from './clipboard-files';
import { DesktopAudioPlayer, type DesktopAudioChunkMeta } from './desktop-audio';
import { DesktopCursorPresenter, type RemoteCursorState } from './desktop-cursor';
import {
  appendDesktopSessionGuardParams,
  buildDesktopGuardConfigPatch,
  loadDesktopSessionOptions,
  saveDesktopSessionOptions,
  type DesktopSessionOptions,
} from './desktop-session-options';
import {
  paintBlobToCanvas,
  parseDesktopBinaryFrame,
  type DesktopFrameMeta,
  type DesktopSource,
} from './desktop-frame';
import { attachDesktopKeyboardLock } from './desktop-keyboard-lock';
import {
  attachDesktopMediaSource,
  formatWeylusEncoderStatus,
  gpuDesktopMaxVideoSize,
  gpuKeyMessage,
  gpuPointerMessage,
  gpuPointerTypes,
  gpuVideoContentRect,
  gpuWheelEventMessage,
  type ClipCaps,
  type WeylusClipboardEvent,
  type WeylusInputCapabilities,
  type WeylusRuntimeStatus,
  type WeylusSelectOption,
} from './desktop-weylus';
import { formatRate } from './monitor-primitives';
import {
  AirhandDesktopStage,
  DesktopProtocolBar,
  MjpegDesktopStage,
  WeylusDesktopStage,
  supportsWebCodecs,
  type AirhandDisplayInfo,
  type AirhandSessionApi,
  type AirhandStats,
  type DesktopProtocolKind,
} from './protocols';

import { clampFloat, clampInt, loadDesktopSettings, saveDesktopSettings, type DesktopSettings } from './desktop-settings';

const request = () => createApiClient(window.location.href);

const DEVICE_SOURCES_STORAGE_KEY = 'auroraops.desktop.device-sources.v1';
const WEYLUS_SOURCES_STORAGE_KEY = 'auroraops.desktop.weylus-sources.v1';

type DesktopState = 'idle' | 'connecting' | 'connected' | 'closed' | 'error';
type DesktopProtocol = DesktopProtocolKind;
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

function isFormField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

const GPU_MOD_CODES: Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', ReadonlySet<string>> = {
  ctrlKey: new Set(['ControlLeft', 'ControlRight', 'Control']),
  altKey: new Set(['AltLeft', 'AltRight', 'Alt', 'AltGraph']),
  shiftKey: new Set(['ShiftLeft', 'ShiftRight', 'Shift']),
  metaKey: new Set(['MetaLeft', 'MetaRight', 'Meta', 'OSLeft', 'OSRight']),
};
const GPU_MOD_FLAGS = ['ctrlKey', 'altKey', 'shiftKey', 'metaKey'] as const;

function isGpuModifier(held: Record<string, unknown>): boolean {
  const code = String(held.code || held.key || '');
  return GPU_MOD_FLAGS.some((flag) => GPU_MOD_CODES[flag].has(code));
}

function InlineSwitch({
  checked,
  disabled,
  label,
  title,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  title?: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      title={title}
      className={cn(
        'inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap select-none text-xs text-foreground',
        disabled && 'cursor-not-allowed opacity-50',
      )}
    >
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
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
  immersive = false,
  onToggleImmersive,
}: {
  device: Device;
  online: boolean;
  immersive?: boolean;
  onToggleImmersive?: () => void;
}) {
  const { session } = useSession();
  const token = session?.token ?? '';
  const wsRef = useRef<WebSocket | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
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

  // RDev input tracking refs
  const lastPointerByIdRef = useRef(new Map<number, { x: number; y: number }>());
  const heldKeysRef = useRef(new Map<string, Record<string, unknown>>());
  const composingRef = useRef(false);
  const ignoreNextTextInputRef = useRef(false);
  const manualClipPullRef = useRef(false);
  const lastWeylusConfigKeyRef = useRef<string>('');

  const [protocol, setProtocol] = useState<DesktopProtocol>('mjpeg');
  const protocolRef = useRef<DesktopProtocol>('mjpeg');
  const [requestedProtocol, setRequestedProtocol] = useState<DesktopProtocol | ''>('');
  const [supportedProtocols, setSupportedProtocols] = useState<DesktopProtocol[]>(['mjpeg']);
  const [allowSessionSwitch, setAllowSessionSwitch] = useState(true);
  const [airhandWsUrl, setAirhandWsUrl] = useState('');
  const [audioAllowed, setAudioAllowed] = useState(false);
  const [audioStatus, setAudioStatus] = useState<AirhandAudioStatus>({ available: false, enabled: false, state: 'off' });
  const [airhandStats, setAirhandStats] = useState<AirhandStats | null>(null);
  const [airhandDisplays, setAirhandDisplays] = useState<AirhandDisplayInfo[]>([]);
  const [airhandMaxFps, setAirhandMaxFps] = useState(60);
  const [airhandQuality, setAirhandQuality] = useState({
    fps: 60,
    bitrateKbps: 8000,
    adaptive: true,
    drawCursor: false,
  });
  const airhandApiRef = useRef<AirhandSessionApi | null>(null);
  protocolRef.current = protocol;

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<DesktopSettings>(() => loadDesktopSettings());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const [deviceSources, setDeviceSources] = useState<Record<string, string>>(() =>
    loadStringMap(DEVICE_SOURCES_STORAGE_KEY),
  );
  const [weylusSourceMemory, setWeylusSourceMemory] = useState<Record<string, string>>(() =>
    loadStringMap(WEYLUS_SOURCES_STORAGE_KEY),
  );

  const [fpsDraft, setFpsDraft] = useState(() => String(loadDesktopSettings().fps));
  const [qualityDraft, setQualityDraft] = useState(() => String(loadDesktopSettings().quality));
  const [maxWidthDraft, setMaxWidthDraft] = useState(() => String(loadDesktopSettings().maxWidth));
  const [maxHeightDraft, setMaxHeightDraft] = useState(() =>
    String(loadDesktopSettings().maxHeight),
  );

  const deviceSourceKey = protocol === 'airhand' ? 'airhand:' + device.id : String(device.id);
  const selectedSource = deviceSources[deviceSourceKey] ?? '';

  // Weylus runtime states
  const [weylusSources, setWeylusSources] = useState<string[]>([]);
  const [weylusSourceIdx, setWeylusSourceIdx] = useState<string>('');
  const weylusSourceIdxRef = useRef<string>('');
  weylusSourceIdxRef.current = weylusSourceIdx;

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
  const [clipCaps, setClipCaps] = useState<ClipCaps | null>(null);
  const [clipStatus, setClipStatus] = useState('');
  const [pointerLocked, setPointerLocked] = useState(false);

  const [state, setState] = useState<DesktopState>('idle');
  const stateRef = useRef<DesktopState>('idle');
  stateRef.current = state;

  const [disconnected, setDisconnected] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [hasFrame, setHasFrame] = useState(false);
  const [meta, setMeta] = useState<DesktopFrameMeta | null>(null);
  const [sources, setSources] = useState<DesktopSource[]>([]);
  const [fpsDisplay, setFpsDisplay] = useState(0);
  const [bpsDisplay, setBpsDisplay] = useState(0);
  const [connectSeq, setConnectSeq] = useState(0);
  const [forceMjpeg, setForceMjpeg] = useState(false);
  const [stageWidth, setStageWidth] = useState(1920);
  const [stageHeight, setStageHeight] = useState(1080);
  const [viewerSize, setViewerSize] = useState<{ w: number; h: number }>({ w: 1280, h: 720 });

  const frameCountRef = useRef(0);
  const frameBytesRef = useRef(0);
  const lastMoveSentRef = useRef(0);
  const metaRef = useRef<DesktopFrameMeta | null>(null);

  const updateSettings = useCallback((patch: Partial<DesktopSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      settingsRef.current = next;
      saveDesktopSettings(next);
      return next;
    });
  }, []);

  const updateDeviceSource = useCallback(
    (source: string) => {
      const key = deviceSourceKey;
      setDeviceSources((prev) => {
        const next = { ...prev, ...loadStringMap(DEVICE_SOURCES_STORAGE_KEY) };
        if (source) next[key] = source;
        else delete next[key];
        saveStringMap(DEVICE_SOURCES_STORAGE_KEY, next);
        return next;
      });
    },
    [deviceSourceKey],
  );

  const updateWeylusSource = useCallback(
    (idx: string, name?: string) => {
      setWeylusSourceIdx(idx);
      weylusSourceIdxRef.current = idx;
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

  const sendRaw = useCallback((payload: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const controlling =
    state === 'connected' && settings.control && (protocol !== 'mjpeg' || !meta?.viewOnly);

  const isInputAllowed = useCallback(() => {
    if (stateRef.current !== 'connected' || !settingsRef.current.control) return false;
    if (protocolRef.current === 'mjpeg' && metaRef.current?.viewOnly) return false;
    return wsRef.current?.readyState === WebSocket.OPEN;
  }, []);

  const sendInput = useCallback(
    (payload: unknown) => {
      if (!isInputAllowed()) return;
      sendRaw(payload);
    },
    [isInputAllowed, sendRaw],
  );

  const clipboard = useDesktopClipboard({
    active: () => stateRef.current === 'connected' && !document.hidden,
    mode: () => settingsRef.current.clipboardMode,
    isWeylus: () => protocolRef.current === 'weylus',
    isOpen: () => wsRef.current?.readyState === WebSocket.OPEN,
    sendWeylus: sendRaw,
    sendMjpeg: sendRaw,
    setClipStatus,
    setCaps: setClipCaps,
  });

  // Per-device session guard & audio options, audio player, cursor state machine, and clipboard file offer manager
  const [sessionOpts, setSessionOpts] = useState<DesktopSessionOptions>(() =>
    loadDesktopSessionOptions(device.id),
  );
  const sessionOptsRef = useRef(sessionOpts);
  sessionOptsRef.current = sessionOpts;
  const audioPlayerRef = useRef<DesktopAudioPlayer | null>(null);
  const cursorPresenterRef = useRef(new DesktopCursorPresenter());
  const [remoteCssCursor, setRemoteCssCursor] = useState<string | null>(null);
  const clipReceiptGuardRef = useRef(new ClipboardReceiptGuard());
  const clipFileOfferRef = useRef(new ClipboardFileOfferManager());
  const [clipFileOffer, setClipFileOffer] = useState<ClipboardFileOffer | null>(null);

  useEffect(() => {
    const loaded = loadDesktopSessionOptions(device.id);
    setSessionOpts(loaded);
    setRemoteCssCursor(null);
    clipFileOfferRef.current.clear();
    setClipFileOffer(null);
    return () => {
      audioPlayerRef.current?.close();
      audioPlayerRef.current = null;
    };
  }, [device.id]);

  const updateSessionOpts = useCallback(
    (patch: Partial<DesktopSessionOptions>) => {
      setSessionOpts((prev) => {
        const next = { ...prev, ...patch };
        saveDesktopSessionOptions(device.id, next);
        if (typeof patch.audioEnabled === 'boolean') {
          if (!audioPlayerRef.current) {
            audioPlayerRef.current = new DesktopAudioPlayer();
          }
          audioPlayerRef.current.setMuted(!patch.audioEnabled);
          sendRaw({ type: 'audio_ctrl', enabled: patch.audioEnabled });
        }
        if (typeof patch.preventSleep === 'boolean' || typeof patch.lockOnDisconnect === 'boolean') {
          sendRaw(
            buildDesktopGuardConfigPatch({
              ...(typeof patch.preventSleep === 'boolean' ? { preventSleep: patch.preventSleep } : {}),
              ...(typeof patch.lockOnDisconnect === 'boolean'
                ? { lockOnDisconnect: patch.lockOnDisconnect }
                : {}),
            }),
          );
        }
        return next;
      });
    },
    [device.id, sendRaw],
  );

  const handlePullClipboardFile = useCallback(
    (fileName: string) => {
      const req = clipFileOfferRef.current.buildPullRequest(fileName);
      if (!req) {
        appToast.warning('文件剪贴板已过期，请在远程设备重新复制');
        setClipFileOffer(null);
        return;
      }
      sendRaw(req);
      appToast.message(`正在拉取剪贴板文件：${fileName}`);
    },
    [sendRaw],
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
        setErrorMsg(cause instanceof Error ? cause.message : 'H.264 视频解码初始化失败');
      },
    });
  }, [closeWeylusVideo, flushWeylusBuffer]);

  const gpuMaxSize = useCallback(
    (scaleOverride?: number) =>
      gpuDesktopMaxVideoSize({
        scale: scaleOverride ?? settingsRef.current.gpuScale,
        ratio: Math.min(window.devicePixelRatio || 1, 3),
        viewer: viewerRef.current ?? stageRef.current,
        viewportWidth: viewerSize.w || window.innerWidth,
        viewportHeight: viewerSize.h || window.innerHeight,
      }),
    [viewerSize.w, viewerSize.h],
  );

  const gpuScaleLabel = useMemo(() => {
    const size = gpuDesktopMaxVideoSize({
      scale: settings.gpuScale,
      ratio: Math.min(window.devicePixelRatio || 1, 3),
      viewer: viewerRef.current ?? stageRef.current,
      viewportWidth: viewerSize.w || window.innerWidth,
      viewportHeight: viewerSize.h || window.innerHeight,
    });
    return size.width === 0 || size.height === 0 ? '原生' : `${size.width}×${size.height}`;
  }, [settings.gpuScale, viewerSize.w, viewerSize.h]);

  /* Clear ephemeral session state when switching to a different device */
  useEffect(() => {
    closeWeylusVideo();
    clipboard.stop();
    clipboard.setCapabilities(null);
    setDisconnected(false);
    setForceMjpeg(false);
    setErrorMsg('');
    setHasFrame(false);
    setMeta(null);
    metaRef.current = null;
    setSources([]);
    setWeylusSources([]);
    setWeylusSourceIdx('');
    weylusSourceIdxRef.current = '';
    lastWeylusConfigKeyRef.current = '';
    setWeylusRuntime(null);
    setVideoDims({ w: 0, h: 0 });
  }, [device.id, closeWeylusVideo, clipboard]);

  useEffect(() => {
    if (state !== 'connected') {
      frameCountRef.current = 0;
      frameBytesRef.current = 0;
      setFpsDisplay((prev) => (prev === 0 ? prev : 0));
      setBpsDisplay((prev) => (prev === 0 ? prev : 0));
      return;
    }
    if (protocol === 'airhand') return;
    const timer = window.setInterval(() => {
      setFpsDisplay(frameCountRef.current);
      setBpsDisplay(frameBytesRef.current);
      frameCountRef.current = 0;
      frameBytesRef.current = 0;
    }, 1000);
    return () => window.clearInterval(timer);
  }, [state, protocol]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let timer: number | undefined;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) {
        setViewerSize((prev) =>
          Math.abs(prev.w - w) >= 64 || Math.abs(prev.h - h) >= 64 ? { w, h } : prev,
        );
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
      timer = window.setTimeout(measure, 600);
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
    (sourceIdxOverride?: string, force = false) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN || protocolRef.current !== 'weylus') return;
      const idxRaw = sourceIdxOverride ?? weylusSourceIdxRef.current;
      if (idxRaw === '') return;
      const s = settingsRef.current;
      const size = gpuMaxSize(s.gpuScale);
      const configPayload = {
        capturable_id: Number(idxRaw),
        capture_cursor: s.showCursor,
        max_width: size.width,
        max_height: size.height,
        client_name: 'auroraops-browser',
        frame_rate: s.gpuEnableVideo ? s.gpuFrameRate : 0,
        encoder: s.encoder || 'auto',
        pointer_backend: s.pointerBackend || 'auto',
        keyboard_backend: s.keyboardBackend || 'auto',
      };
      const key = `${JSON.stringify(configPayload)}|${s.gpuEnableVideo ? 1 : 0}`;
      if (!force && lastWeylusConfigKeyRef.current === key) return;
      lastWeylusConfigKeyRef.current = key;
      ws.send(JSON.stringify({ Config: configPayload }));
      ws.send(JSON.stringify(s.gpuEnableVideo ? 'ResumeVideo' : 'PauseVideo'));
    },
    [gpuMaxSize],
  );

  const sendWeylusConfigRef = useRef<(sourceIdxOverride?: string, force?: boolean) => void>(() => {});
  sendWeylusConfigRef.current = sendWeylusConfig;
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || protocol !== 'weylus') return;
    sendWeylusConfig();
  }, [
    protocol,
    settings.showCursor,
    settings.encoder,
    settings.pointerBackend,
    settings.keyboardBackend,
    settings.gpuEnableVideo,
    settings.gpuFrameRate,
    settings.gpuScale,
    weylusSourceIdx,
    sendWeylusConfig,
  ]);

  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || protocol === 'weylus') return;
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
    effectiveBounds.maxWidth,
    effectiveBounds.maxHeight,
    selectedSource,
  ]);

  /* Restart clipboard sync timer whenever clipboardMode changes */
  useEffect(() => {
    clipboard.start();
  }, [settings.clipboardMode, clipboard]);

  /* Exit pointer lock immediately if the toggle is turned off */
  useEffect(() => {
    if (!settings.pointerLock && document.pointerLockElement === overlayRef.current) {
      try {
        document.exitPointerLock?.();
      } catch {
        /* ignore */
      }
    }
  }, [settings.pointerLock]);

  const releaseAllKeys = useCallback(() => {
    if (protocolRef.current === 'weylus') {
      if (heldKeysRef.current.size > 0) {
        for (const held of heldKeysRef.current.values()) {
          sendRaw({
            KeyboardEvent: {
              ...held,
              event_type: 'up',
              ctrl: false,
              alt: false,
              shift: false,
              meta: false,
            },
          });
        }
        heldKeysRef.current.clear();
      }
      sendRaw('ReleaseKeyboard');
    } else {
      sendRaw({ type: 'release_all' });
    }
  }, [sendRaw]);

  useEffect(() => {
    if (!settings.control) releaseAllKeys();
  }, [settings.control, releaseAllKeys]);

  const sendSpecialKeyCombo = (combo: (typeof SPECIAL_KEYS)[number]) => {
    if (!controlling) return;
    if (protocol === 'airhand') {
      airhandApiRef.current?.sendKeyCombo(combo.keys.map((key) => key.code));
      airhandApiRef.current?.canvas.focus({ preventScroll: true });
      return;
    }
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
    const target = protocol === 'weylus' ? overlayRef.current : canvasRef.current;
    target?.focus({ preventScroll: true });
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
      if (protocol === 'airhand') {
        airhandApiRef.current?.sendClipboard(text);
      } else if (protocol === 'weylus') {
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
    manualClipPullRef.current = true;
    if (protocol === 'airhand') {
      airhandApiRef.current?.pullClipboard();
    } else if (protocol === 'weylus') {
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

  const getWeylusContentRect = useCallback(() => {
    const overlay = overlayRef.current;
    const video = videoRef.current;
    const rect = overlay?.getBoundingClientRect() ?? video?.getBoundingClientRect();
    if (!rect) return { left: 0, top: 0, width: 1, height: 1 };
    return gpuVideoContentRect({
      rect,
      videoWidth: video?.videoWidth || 0,
      videoHeight: video?.videoHeight || 0,
      fit: settingsRef.current.fit,
      stretch: settingsRef.current.gpuStretch,
    });
  }, []);

  const buildWeylusPointerMsg = useCallback(
    (
      event: PointerEvent,
      eventType:
        | 'pointerdown'
        | 'pointerup'
        | 'pointermove'
        | 'pointercancel'
        | 'pointerover'
        | 'pointerenter'
        | 'pointerleave'
        | 'pointerout',
      point?: { x: number; y: number },
    ) => {
      const previous = lastPointerByIdRef.current.get(event.pointerId) || {
        x: event.clientX,
        y: event.clientY,
      };
      lastPointerByIdRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      return gpuPointerMessage(event, {
        rect: getWeylusContentRect(),
        previous,
        eventType,
        minPressure: settingsRef.current.gpuMinPressure,
        point,
      });
    },
    [getWeylusContentRect],
  );

  const sendWeylusTextInput = useCallback(
    (text: string | null) => {
      if (!text || protocolRef.current !== 'weylus' || !isInputAllowed()) return;
      sendRaw({ TextInputEvent: { text } });
    },
    [isInputAllowed, sendRaw],
  );

  /* RDev-aligned Weylus overlay input wiring:
   * - Pointer Lock with virtual normalized cursor & safe button release on Esc
   * - Global Mouse page-wide cursor tracking
   * - Fullscreen Keyboard Lock API
   * - Pointer type filtering (mouse / pen / touch) + minPressure + coalesced moves
   * - Modifier key reconciliation (prevents stuck Ctrl/Alt/Shift/Meta)
   * - IME composition / beforeinput / paste -> TextInputEvent
   * - Visibility pause/resume + clipboard focus polling
   */
  useEffect(() => {
    const overlay = overlayRef.current;
    const canvas = canvasRef.current;
    const cleanups: (() => void)[] = [];

    if (overlay && protocol === 'weylus') {
      const doc = overlay.ownerDocument;
      cleanups.push(
        attachDesktopKeyboardLock(
          overlay,
          () => isInputAllowed() && doc.activeElement === overlay,
        ),
      );

      let locked = false;
      let virtualX = 0.5;
      let virtualY = 0.5;
      const lockedPoint = { x: 0.5, y: 0.5 };
      const pressedAt = new Map<string, PointerEvent>();
      const pressedKey = (ev: PointerEvent) => `${ev.pointerId ?? 0}:${ev.button}`;

      const allowedPointerTypes = () =>
        gpuPointerTypes({
          enableMouse: settingsRef.current.gpuEnableMouse,
          enablePen: settingsRef.current.gpuEnablePen,
          enableTouch: settingsRef.current.gpuEnableTouch,
        });

      const releasePressedButtons = (point?: { x: number; y: number }, pointerId?: number) => {
        if (!pressedAt.size) return;
        for (const [key, ev] of Array.from(pressedAt.entries())) {
          if (pointerId !== undefined && ev.pointerId !== pointerId) continue;
          const msg = buildWeylusPointerMsg(ev, 'pointerup', point);
          msg.PointerEvent.buttons = 0;
          sendRaw(msg);
          pressedAt.delete(key);
        }
      };

      const onLockChange = () => {
        const next = doc.pointerLockElement === overlay;
        if (next === locked) return;
        locked = next;
        setPointerLocked(next);
        if (locked) {
          virtualX = 0.5;
          virtualY = 0.5;
          lockedPoint.x = virtualX;
          lockedPoint.y = virtualY;
          return;
        }
        releasePressedButtons({ x: virtualX, y: virtualY });
      };
      doc.addEventListener('pointerlockchange', onLockChange);
      cleanups.push(() => {
        doc.removeEventListener('pointerlockchange', onLockChange);
        setPointerLocked(false);
      });

      const trackLockedMove = (ev: PointerEvent) => {
        const rect = overlay.getBoundingClientRect();
        virtualX = Math.max(
          0,
          Math.min(1, virtualX + (ev.movementX || 0) / Math.max(1, rect.width)),
        );
        virtualY = Math.max(
          0,
          Math.min(1, virtualY + (ev.movementY || 0) / Math.max(1, rect.height)),
        );
        lockedPoint.x = virtualX;
        lockedPoint.y = virtualY;
        return lockedPoint;
      };

      const releaseGpuMetaChords = () => {
        for (const [id, held] of Array.from(heldKeysRef.current.entries())) {
          if (isGpuModifier(held) || held.meta !== true) continue;
          sendRaw({
            KeyboardEvent: {
              ...held,
              event_type: 'up',
              ctrl: false,
              alt: false,
              shift: false,
              meta: false,
            },
          });
          heldKeysRef.current.delete(id);
        }
      };

      const reconcileGpuModifiers = (e: KeyboardEvent | MouseEvent, ignoreIdentity?: string) => {
        if (!heldKeysRef.current.size) return;
        let metaReleased = false;
        for (const flag of GPU_MOD_FLAGS) {
          if (e[flag]) continue;
          for (const [id, held] of Array.from(heldKeysRef.current.entries())) {
            if (id === ignoreIdentity) continue;
            const code = String(held.code || held.key || '');
            if (!GPU_MOD_CODES[flag].has(code)) continue;
            sendRaw({
              KeyboardEvent: {
                ...held,
                event_type: 'up',
                ctrl: e.ctrlKey,
                alt: e.altKey,
                shift: e.shiftKey,
                meta: e.metaKey,
              },
            });
            heldKeysRef.current.delete(id);
            if (flag === 'metaKey') metaReleased = true;
          }
        }
        if (metaReleased) {
          const stillMeta = Array.from(heldKeysRef.current.values()).some((held) =>
            GPU_MOD_CODES.metaKey.has(String(held.code || held.key || '')),
          );
          if (!stillMeta) releaseGpuMetaChords();
        }
      };

      const onOverlay = <E extends Event>(
        type: string,
        fn: (e: E) => void,
        opts?: AddEventListenerOptions,
      ) => {
        const listener = fn as EventListener;
        overlay.addEventListener(type, listener, opts);
        cleanups.push(() => overlay.removeEventListener(type, listener, opts));
      };

      onOverlay('contextmenu', (e) => e.preventDefault());
      onOverlay('auxclick', (e) => e.preventDefault());

      for (const type of [
        'pointerdown',
        'pointermove',
        'pointerup',
        'pointercancel',
        'pointerover',
        'pointerenter',
        'pointerleave',
        'pointerout',
      ] as const) {
        onOverlay<PointerEvent>(type, (e) => {
          if (!isInputAllowed()) return;
          if (!allowedPointerTypes().includes(e.pointerType || 'mouse')) return;
          if (type === 'pointerdown') overlay.focus({ preventScroll: true });
          if (type === 'pointerdown' || type === 'pointermove' || type === 'pointerup') {
            reconcileGpuModifiers(e);
          }
          const coalesced =
            type === 'pointermove' && typeof e.getCoalescedEvents === 'function'
              ? e.getCoalescedEvents()
              : null;
          const events = coalesced && coalesced.length > 0 ? coalesced : [e];
          for (const ev of events) {
            const point = locked && type === 'pointermove' ? trackLockedMove(ev) : undefined;
            sendRaw(buildWeylusPointerMsg(ev, type, locked ? (point ?? lockedPoint) : undefined));
            if (type === 'pointerdown') pressedAt.set(pressedKey(ev), ev);
            else if (type === 'pointerup') pressedAt.delete(pressedKey(ev));
            else if (type === 'pointercancel') {
              for (const [key, held] of Array.from(pressedAt.entries())) {
                if (held.pointerId === ev.pointerId) pressedAt.delete(key);
              }
            }
          }
          const canLockPointer = e.pointerType !== 'touch' && e.pointerType !== 'pen';
          if (type === 'pointerdown' && !locked) {
            if (
              canLockPointer &&
              settingsRef.current.pointerLock &&
              typeof overlay.requestPointerLock === 'function'
            ) {
              try {
                const req = overlay.requestPointerLock() as unknown as Promise<void> | undefined;
                req?.catch?.(() => {});
              } catch {
                /* optional */
              }
            } else if (overlay.setPointerCapture) {
              try {
                overlay.setPointerCapture(e.pointerId);
              } catch {
                /* optional */
              }
            }
          } else if (
            (type === 'pointerup' || type === 'pointercancel') &&
            !locked &&
            overlay.hasPointerCapture?.(e.pointerId)
          ) {
            try {
              overlay.releasePointerCapture(e.pointerId);
            } catch {
              /* ignore */
            }
          }
          e.preventDefault();
          e.stopPropagation();
        });
      }

      onOverlay<PointerEvent>('lostpointercapture', (e) => {
        if (!locked) {
          releasePressedButtons(
            undefined,
            typeof e.pointerId === 'number' ? e.pointerId : undefined,
          );
        }
      });

      onOverlay<WheelEvent>(
        'wheel',
        (e) => {
          if (!isInputAllowed() || !settingsRef.current.gpuEnableMouse) return;
          reconcileGpuModifiers(e);
          sendRaw(gpuWheelEventMessage(e));
          e.preventDefault();
          e.stopPropagation();
        },
        { passive: false },
      );

      onOverlay('blur', () => {
        releaseAllKeys();
        composingRef.current = false;
        ignoreNextTextInputRef.current = false;
      });

      onOverlay<KeyboardEvent>('keydown', (e) => {
        if (!isInputAllowed()) return;
        if (composingRef.current || e.isComposing || e.key === 'Process' || e.keyCode === 229) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        const identity = `${e.code || e.key}:${e.location}`;
        reconcileGpuModifiers(e, identity);
        const eventType = e.repeat && heldKeysRef.current.has(identity) ? 'repeat' : 'down';
        const msg = gpuKeyMessage(e, eventType);
        sendRaw(msg);
        if (eventType === 'down') heldKeysRef.current.set(identity, msg.KeyboardEvent);
        e.preventDefault();
        e.stopPropagation();
      });

      onOverlay<KeyboardEvent>('keyup', (e) => {
        const identity = `${e.code || e.key}:${e.location}`;
        if (!heldKeysRef.current.has(identity)) return;
        reconcileGpuModifiers(e, identity);
        const msg = gpuKeyMessage(e, 'up');
        sendRaw(msg);
        heldKeysRef.current.delete(identity);
        if (GPU_MOD_CODES.metaKey.has(e.code || e.key)) {
          const stillMeta = Array.from(heldKeysRef.current.values()).some((held) =>
            GPU_MOD_CODES.metaKey.has(String(held.code || held.key || '')),
          );
          if (!stillMeta) releaseGpuMetaChords();
        }
        e.preventDefault();
        e.stopPropagation();
      });

      // Global Mouse tracking for Weylus (when pointer is outside overlay)
      const onGlobalMove = (e: PointerEvent) => {
        if (locked || !settingsRef.current.globalMouse || !isInputAllowed()) return;
        if (!allowedPointerTypes().includes(e.pointerType || 'mouse')) return;
        if (e.target === overlay || overlay.contains(e.target as Node)) return;
        const now = performance.now();
        if (now - lastMoveSentRef.current < 16) return;
        lastMoveSentRef.current = now;
        sendRaw(buildWeylusPointerMsg(e, 'pointermove'));
      };
      window.addEventListener('pointermove', onGlobalMove);
      cleanups.push(() => window.removeEventListener('pointermove', onGlobalMove));
    } else if (canvas && protocol === 'mjpeg') {
      cleanups.push(
        attachDesktopKeyboardLock(
          canvas,
          () => isInputAllowed() && document.activeElement === stageRef.current,
        ),
      );
      const onGlobalMoveMjpeg = (e: PointerEvent) => {
        if (!settingsRef.current.globalMouse || !isInputAllowed()) return;
        if (e.target === canvas) return;
        const now = performance.now();
        if (now - lastMoveSentRef.current < 20) return;
        const pt = mapPointerCoords(e.clientX, e.clientY);
        if (!pt) return;
        lastMoveSentRef.current = now;
        sendInput({ type: 'mouse_move', x: pt.x, y: pt.y });
      };
      window.addEventListener('pointermove', onGlobalMoveMjpeg);
      cleanups.push(() => window.removeEventListener('pointermove', onGlobalMoveMjpeg));
    }

    return () => {
      for (const fn of cleanups) fn();
    };
  }, [
    protocol,
    isInputAllowed,
    buildWeylusPointerMsg,
    sendRaw,
    releaseAllKeys,
    mapPointerCoords,
    sendInput,
  ]);

  /* Window-level capture: focus/blur, visibility pause/resume, IME & paste */
  useEffect(() => {
    const ownsText = () =>
      protocolRef.current === 'weylus' &&
      isInputAllowed() &&
      !document.hidden &&
      document.activeElement === overlayRef.current;

    const onFocus = () => clipboard.poll();
    const onBlur = () => releaseAllKeys();
    const onVis = () => {
      if (document.hidden) {
        releaseAllKeys();
        if (protocolRef.current === 'weylus') sendRaw('PauseVideo');
        return;
      }
      clipboard.poll();
      if (protocolRef.current === 'weylus' && settingsRef.current.gpuEnableVideo) {
        sendRaw('ResumeVideo');
      }
    };
    const onBeforeInput = (e: InputEvent) => {
      if (!ownsText() || isFormField(e.target)) return;
      if (
        e.inputType === 'insertCompositionText' ||
        (e.inputType === 'insertText' && ignoreNextTextInputRef.current)
      ) {
        ignoreNextTextInputRef.current = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.inputType !== 'insertText' && e.inputType !== 'insertLineBreak') return;
      sendWeylusTextInput(e.inputType === 'insertLineBreak' ? '\n' : e.data);
      e.preventDefault();
      e.stopPropagation();
    };
    const onPaste = (e: ClipboardEvent) => {
      if (!ownsText() || isFormField(e.target)) return;
      sendWeylusTextInput(e.clipboardData?.getData('text') || '');
      e.preventDefault();
      e.stopPropagation();
    };
    const onCompStart = (e: CompositionEvent) => {
      if (!ownsText()) return;
      composingRef.current = true;
      e.preventDefault();
      e.stopPropagation();
    };
    const onCompEnd = (e: CompositionEvent) => {
      if (!ownsText()) return;
      composingRef.current = false;
      ignoreNextTextInputRef.current = true;
      sendWeylusTextInput(e.data || '');
      window.setTimeout(() => {
        ignoreNextTextInputRef.current = false;
      }, 0);
      e.preventDefault();
      e.stopPropagation();
    };

    window.addEventListener('focus', onFocus, true);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVis, true);
    window.addEventListener('beforeinput', onBeforeInput as EventListener, true);
    window.addEventListener('paste', onPaste as EventListener, true);
    window.addEventListener('compositionstart', onCompStart as EventListener, true);
    window.addEventListener('compositionend', onCompEnd as EventListener, true);
    return () => {
      window.removeEventListener('focus', onFocus, true);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVis, true);
      window.removeEventListener('beforeinput', onBeforeInput as EventListener, true);
      window.removeEventListener('paste', onPaste as EventListener, true);
      window.removeEventListener('compositionstart', onCompStart as EventListener, true);
      window.removeEventListener('compositionend', onCompEnd as EventListener, true);
    };
  }, [clipboard, isInputAllowed, releaseAllKeys, sendRaw, sendWeylusTextInput]);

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
    setAirhandWsUrl('');
    setHasFrame(false);
    manualClipPullRef.current = false;
    if (!token || !device.id || disconnected) return;
    let cancelled = false;
    setState('connecting');
    setErrorMsg('');

    request()<{
      sessionId: string;
      desktopProtocol?: DesktopProtocol;
      supportedProtocols?: DesktopProtocol[];
      gpuWsPath?: string;
      airhandWsPath?: string;
      airhandTransport?: string;
      desktopConfig?: {
        allowSessionSwitch?: boolean;
        maxFps?: number;
        bitrateKbps?: number;
        adaptiveBitrate?: boolean;
        localCursor?: boolean;
        audioEnabled?: boolean;
      };
    }>('/opsDevice/desktop/create', {
      token,
      method: 'POST',
      body: {
        deviceId: device.id,
        ...(requestedProtocol ? { protocol: requestedProtocol } : {}),
      },
    })
      .then((created) => {
        if (cancelled) return;
        const sup: DesktopProtocol[] =
          created.supportedProtocols && created.supportedProtocols.length > 0
            ? created.supportedProtocols
            : ['mjpeg'];
        setSupportedProtocols(sup);
        if (typeof created.desktopConfig?.allowSessionSwitch === 'boolean') {
          setAllowSessionSwitch(created.desktopConfig.allowSessionSwitch);
        }
        setAudioAllowed(created.desktopConfig?.audioEnabled === true);
        if (created.desktopConfig) {
          const maxFps = created.desktopConfig.maxFps || 60;
          setAirhandMaxFps(maxFps);
          setAirhandQuality({
            fps: maxFps,
            bitrateKbps: created.desktopConfig.bitrateKbps || 8000,
            adaptive: created.desktopConfig.adaptiveBitrate ?? true,
            drawCursor: !(created.desktopConfig.localCursor ?? true),
          });
        }

        const wantAirhand =
          !forceMjpeg &&
          created.desktopProtocol === 'airhand' &&
          Boolean(created.airhandWsPath) &&
          supportsWebCodecs();

        if (!forceMjpeg && created.desktopProtocol === 'airhand' && !supportsWebCodecs()) {
          appToast.warning('当前浏览器不支持 WebCodecs，已自动回退到兼容桌面协议');
        }

        if (wantAirhand && created.airhandWsPath) {
          setProtocol('airhand');
          protocolRef.current = 'airhand';
          setAirhandStats(null);
          setAirhandDisplays([]);
          const wsUrl = buildAdminWSUrl('/opsDevice/desktop/airhand-ws', {
            transport: created.airhandTransport ?? '',
            sessionId: created.sessionId,
          });
          setAirhandWsUrl(wsUrl);
          return;
        }
        setAirhandWsUrl('');

        const useWeylus =
          !forceMjpeg &&
          (created.desktopProtocol === 'weylus' ||
            (created.desktopProtocol === 'airhand' && !wantAirhand)) &&
          Boolean(created.gpuWsPath);
        setProtocol(useWeylus ? 'weylus' : 'mjpeg');
        protocolRef.current = useWeylus ? 'weylus' : 'mjpeg';

        if (useWeylus) {
          let weylusConfirmed = false;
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
              weylusConfirmed = true;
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
                    ClipboardCapabilities?: ClipCaps;
                    ClipboardContent?: WeylusClipboardEvent;
                    RuntimeStatus?: WeylusRuntimeStatus;
                    ConfigError?: string;
                    Error?: string;
                  };
              if (msg === 'NewVideo') {
                weylusConfirmed = true;
                startWeylusMedia();
              } else if (msg === 'ConfigOk') {
                weylusConfirmed = true;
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
                  weylusSourceIdxRef.current = idxStr;
                  sendWeylusConfigRef.current(idxStr, true);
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
                } else if (msg.ClipboardCapabilities) {
                  clipboard.setCapabilities(msg.ClipboardCapabilities);
                } else if (msg.RuntimeStatus) {
                  setWeylusRuntime((prev) => ({ ...prev, ...msg.RuntimeStatus }));
                } else if (msg.ClipboardContent) {
                  if (manualClipPullRef.current) {
                    manualClipPullRef.current = false;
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
                  }
                  clipboard.handleRemote(msg.ClipboardContent);
                } else if (msg.ConfigError) {
                  setErrorMsg(msg.ConfigError);
                } else if (msg.Error) {
                  if (String(msg.Error).startsWith('clipboard:')) {
                    clipboard.failRemote(msg.Error);
                  } else {
                    setErrorMsg(msg.Error);
                  }
                }
              }
            } catch {
              /* ignore */
            }
          });

          ws.addEventListener('close', (ev) => {
            if (!cancelled && wsRef.current === ws) {
              wsRef.current = null;
              clipboard.stop();
              clipboard.setCapabilities(null);
              if (!weylusConfirmed && ev.code !== 1000 && ev.code !== 1008) {
                setForceMjpeg(true);
                appToast.message('GPU 桌面通道暂不可用，已自动切换为兼容画面模式');
                return;
              }
              setState((prev) => (prev === 'error' ? prev : 'closed'));
            }
          });

          ws.addEventListener('error', () => {
            if (!cancelled) {
              setState('error');
              setErrorMsg('远程桌面连接异常中断。');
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
        const guardParams = appendDesktopSessionGuardParams(new URLSearchParams(), sessionOptsRef.current);
        guardParams.forEach((v, k) => {
          query[k] = v;
        });

        const wsUrl = buildAdminWSUrl('/opsDevice/desktop/ws', query);
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.addEventListener('open', () => {
          ws.send(JSON.stringify({ type: 'auth', token }));
          if (sessionOptsRef.current.audioEnabled) {
            if (!audioPlayerRef.current) audioPlayerRef.current = new DesktopAudioPlayer();
            audioPlayerRef.current.setMuted(false);
            ws.send(JSON.stringify({ type: 'audio_ctrl', enabled: true }));
          }
          if (!cancelled) {
            setState('connected');
            clipboard.setCapabilities({
              supported: true,
              read: true,
              write: true,
              formats: ['text/plain'],
              maxBytes: 1024 * 1024,
            });
          }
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
              meta?: DesktopFrameMeta & Partial<DesktopAudioChunkMeta> & Partial<RemoteCursorState>;
              data?: string;
              error?: string;
              payload?: {
                action?: string;
                ok?: boolean;
                text?: string;
                error?: string;
                offerId?: string;
                files?: ClipboardFileEntry[];
                name?: string;
                data?: string;
              };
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
            } else if (msg.type === 'audio' && msg.data) {
              if (!audioPlayerRef.current) {
                audioPlayerRef.current = new DesktopAudioPlayer();
                audioPlayerRef.current.setMuted(!sessionOptsRef.current.audioEnabled);
              }
              audioPlayerRef.current.enqueueBase64Chunk(msg.data, msg.meta);
            } else if (msg.type === 'cursor' && msg.meta && msg.meta.renderMode) {
              cursorPresenterRef.current.observe(msg.meta as RemoteCursorState);
              const platform = (device.osName || '').toLowerCase().includes('win')
                ? 'windows'
                : (device.osName || '').toLowerCase().includes('mac')
                  ? 'macos'
                  : 'linux';
              setRemoteCssCursor(cursorPresenterRef.current.resolveCssCursor(Date.now(), platform));
            } else if (msg.type === 'clipboard' && msg.payload) {
              if (msg.payload.action === 'write') {
                if (msg.payload.ok) appToast.success('已同步本地剪贴板到远程设备');
                else appToast.error(msg.payload.error || '写入远程剪贴板失败');
              } else if (msg.payload.action === 'file_offer' && msg.payload.offerId && Array.isArray(msg.payload.files)) {
                clipFileOfferRef.current.setOffer(msg.payload.offerId, msg.payload.files);
                setClipFileOffer(clipFileOfferRef.current.getActiveOffer());
              } else if (msg.payload.action === 'file_data' && msg.payload.data && msg.payload.name) {
                const raw = atob(msg.payload.data);
                const bytes = new Uint8Array(raw.length);
                for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
                const url = URL.createObjectURL(new Blob([bytes]));
                const a = document.createElement('a');
                a.href = url;
                a.download = msg.payload.name;
                a.click();
                URL.revokeObjectURL(url);
                appToast.success(`已接收远程剪贴板文件：${msg.payload.name}`);
              } else if (msg.payload.action === 'read') {
                if (msg.payload.ok && typeof msg.payload.text === 'string') {
                  clipReceiptGuardRef.current.recordRemoteWrite(msg.payload.text);
                  if (manualClipPullRef.current) {
                    manualClipPullRef.current = false;
                    if (navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(msg.payload.text).then(
                        () => appToast.success('已获取远程剪贴板并复制到本地'),
                        () => appToast.message(`远程剪贴板内容：${msg.payload?.text?.slice(0, 80)}`),
                      );
                    } else {
                      appToast.message(`远程剪贴板内容：${msg.payload.text.slice(0, 80)}`);
                    }
                  }
                  clipboard.handleRemote({ text: msg.payload.text });
                } else {
                  const err = msg.payload.error || '读取远程剪贴板失败';
                  if (manualClipPullRef.current) {
                    manualClipPullRef.current = false;
                    appToast.error(err);
                  }
                  clipboard.failRemote(err);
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
            clipboard.stop();
            clipboard.setCapabilities(null);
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
      clipboard.stop();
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
    forceMjpeg,
    requestedProtocol,
    schedulePaint,
    startWeylusMedia,
    flushWeylusBuffer,
    closeWeylusVideo,
    clipboard,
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
    const canvas = protocol === 'airhand' ? airhandApiRef.current?.canvas : canvasRef.current;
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

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [scaleMode, setScaleMode] = useState<DesktopScaleMode>(() =>
    settings.fit === 'actual' ? 'actual' : settings.gpuStretch ? 'fill' : 'fit',
  );

  const handleScaleModeChange = useCallback(
    (next: DesktopScaleMode) => {
      setScaleMode(next);
      if (next === 'actual') {
        updateSettings({ fit: 'actual', gpuStretch: false });
      } else if (next === 'fill') {
        updateSettings({ fit: 'fit', gpuStretch: true });
      } else {
        updateSettings({ fit: 'fit', gpuStretch: false });
      }
    },
    [updateSettings],
  );

  useEffect(() => {
    const onFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement && stageRef.current && document.fullscreenElement === stageRef.current);
      setIsFullscreen(active);
      if (!active) {
        // TailRemote-style safeguard: ensure no modifier keys stay stuck when exiting fullscreen.
        releaseAllKeys();
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [releaseAllKeys]);

  const handleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.();
    } else {
      void el
        .requestFullscreen?.()
        .then(() => {
          const surface = protocolRef.current === 'weylus' ? overlayRef.current : protocolRef.current === 'airhand' ? airhandApiRef.current?.canvas : canvasRef.current;
          surface?.focus({ preventScroll: true });
        })
        .catch(() => {
          /* Fullscreen may be denied by browser policy. */
        });
    }
  };

  const sourceSelectOptions = useMemo(() => {
    if (protocol === 'weylus') {
      return weylusSources.map((name, idx) => ({ value: String(idx), label: name }));
    }
    if (protocol === 'airhand') {
      return [{ value: '', label: '自动（主显示器）' }, ...airhandDisplays.filter((d) => d.id && d.id !== 'auto').map((d) => ({
        value: d.id,
        label: [d.label || d.id, d.width && d.height ? d.width + '×' + d.height : '', d.primary ? '主屏' : ''].filter(Boolean).join(' · '),
      }))];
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
  }, [protocol, weylusSources, sources, selectedSource, airhandDisplays]);

  const [wolPending, setWolPending] = useState(false);

  const handleWakeOnLan = useCallback(async () => {
    const id = Number(device.id);
    if (!token || !id || wolPending) return;
    setWolPending(true);
    try {
      await batchDevicePower(token, 'wol', [id]);
      appToast.success(`已向 ${device.name || `#${id}`} 发送远程唤醒 (WOL) 指令，上线后将自动重连`);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '发送远程唤醒失败');
    } finally {
      setWolPending(false);
    }
  }, [device.id, device.name, token, wolPending]);

  // Auto-reconnect automatically when the target device recovers from offline -> online.
  const prevOnlineRef = useRef(online);
  useEffect(() => {
    const wasOnline = prevOnlineRef.current;
    prevOnlineRef.current = online;
    if (!wasOnline && online && !disconnected && state !== 'connected' && state !== 'connecting') {
      setErrorMsg('');
      setConnectSeq((s) => s + 1);
    }
  }, [online, disconnected, state]);

  const isOfflineIdle = !online && state !== 'connected' && state !== 'connecting';
  const statusTone = isOfflineIdle
    ? 'neutral'
    : state === 'connected'
      ? 'positive'
      : state === 'connecting'
        ? 'info'
        : state === 'error'
          ? 'destructive'
          : 'neutral';
  const statusLabel = isOfflineIdle
    ? '等待设备上线'
    : state === 'connected'
      ? '已连接'
      : state === 'connecting'
        ? '连接中…'
        : state === 'error'
          ? '连接异常'
          : '已断开';

  const streamInfo = useMemo(() => {
    if (protocol === 'airhand') {
      const parts: string[] = [
        airhandStats?.transport === 'quic' ? 'Airhand QUIC 4433' : 'Airhand WSS',
        (airhandStats?.codec || 'H.264').toUpperCase(),
      ];
      if (airhandStats?.width && airhandStats?.height) {
        parts.push(`${airhandStats.width}×${airhandStats.height}`);
      }
      if (airhandStats?.rttMs) parts.push(`RTT ${airhandStats.rttMs}ms`);
      if (airhandDisplays.length > 1) parts.push(`${airhandDisplays.length} 屏`);
      return parts.join(' · ');
    }
    if (protocol === 'weylus') {
      const parts: string[] = ['H.264'];
      if (videoDims.w > 0 && videoDims.h > 0) parts.push(`${videoDims.w}×${videoDims.h}`);
      if (weylusRuntime?.captureBackend) parts.push(`采集: ${weylusRuntime.captureBackend}`);
      const enc = formatWeylusEncoderStatus(weylusRuntime);
      if (enc) parts.push(enc);
      if (weylusRuntime?.pointerBackend) parts.push(`输入: ${weylusRuntime.pointerBackend}`);
      if (pointerLocked) parts.push('指针已锁定 (Esc 释放)');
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
  }, [protocol, videoDims, weylusRuntime, meta, pointerLocked, airhandStats, airhandDisplays.length]);

  // Fixed-width segments keep the toolbar from jittering as numbers change.
  const frameParts: { text: string; ch: number }[] = state !== 'connected' ? [] : protocol === 'airhand'
    ? [
        airhandStats?.width ? { text: `${airhandStats.width}×${airhandStats.height}`, ch: 9 } : null,
        airhandStats?.fps ? { text: `${Math.round(airhandStats.fps)} fps`, ch: 7 } : null,
        airhandStats?.rttMs ? { text: `${Number(airhandStats.rttMs).toFixed(1)} ms`, ch: 8 } : null,
      ].filter((x): x is { text: string; ch: number } => Boolean(x))
    : [
        { text: `${fpsDisplay} fps`, ch: 7 },
        { text: formatRate(bpsDisplay), ch: 10 },
      ];
  const frameLine = frameParts.map((x) => x.text).join(' · ');

  const gpuObjectFit =
    settings.fit === 'actual' ? 'none' : settings.gpuStretch ? 'fill' : 'contain';

  return (
    <Card
      className={cn(
        'flex min-h-[520px] flex-col overflow-hidden',
        immersive ? 'h-[calc(100dvh-5rem)]' : 'h-[calc(100dvh-8.25rem)]',
      )}
      data-desktop-workspace=""
      data-desktop-protocol={protocol}
    >
      {/* Slim Single-Row Primary Control Bar (Stitch v2 aligned) */}
      <div className="flex min-h-[42px] flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5 border-b border-border-seam bg-sidebar/95 px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge dot tone={statusTone}>
            {statusLabel}
          </Badge>
          {immersive && <span className="max-w-44 truncate font-semibold">{device.name}</span>}
          {!isOfflineIdle && (
            <DesktopProtocolBar
              protocol={protocol}
              connected={state === 'connected'}
              airhandTransport={airhandStats?.transport}
              allowSessionSwitch={allowSessionSwitch}
              supportedProtocols={supportedProtocols}
              onSelectProtocol={(p) => {
                setDisconnected(false);
                setForceMjpeg(p === 'mjpeg');
                setRequestedProtocol(p);
                setConnectSeq((n) => n + 1);
              }}
            />
          )}
          {frameLine && (
            <Tooltip label={[streamInfo, frameLine].filter(Boolean).join(' · ')}>
              <span className="hidden cursor-help items-center rounded-md bg-timeline-accent/10 px-2 py-0.5 font-mono text-2xs text-timeline-accent tabular-nums xl:inline-flex">
                {frameParts.map((x, i) => (
                  <span key={i} className="inline-flex items-center">
                    {i > 0 && <span className="px-1 opacity-50">·</span>}
                    <span className="inline-block text-right" style={{ minWidth: `${x.ch}ch` }}>
                      {x.text}
                    </span>
                  </span>
                ))}
              </span>
            </Tooltip>
          )}
          {protocol === 'weylus' && !settings.gpuEnableVideo && state === 'connected' && (
            <Badge pill tone="warning">
              视频已暂停
            </Badge>
          )}
          {protocol === 'mjpeg' && meta?.viewOnly && (
            <Badge pill tone="warning">
              仅查看
            </Badge>
          )}
          {controlling && (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-success/10 px-2 py-0.5 text-2xs text-success-foreground">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
              <span>正在控制中</span>
              <button
                type="button"
                onClick={() => updateSettings({ control: false })}
                className="cursor-pointer rounded text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                释放控制
              </button>
            </span>
          )}
          {!online && !isOfflineIdle && (
            <Badge pill tone="warning">
              设备离线
            </Badge>
          )}
        </div>

        <div className="session-actions" role="group" aria-label="远程桌面操作">
          {protocol === 'airhand' && (
            <Button
              kind={audioStatus.enabled ? 'secondary' : 'quiet'}
              disabled={state !== 'connected' || !audioAllowed || !audioStatus.available}
              aria-pressed={audioStatus.enabled}
              title={
                !audioAllowed
                  ? '请在远程桌面设置中启用系统声音'
                  : !audioStatus.available
                    ? '当前客户端未提供音频能力'
                    : audioStatus.message || '播放远程设备的系统声音'
              }
              onClick={() => airhandApiRef.current?.setAudio(!audioStatus.enabled)}
              className="h-7 gap-1.5 px-2 text-xs"
            >
              <DesktopSvgIcon
                name={audioStatus.enabled ? 'volumeOn' : 'volumeOff'}
                size={14}
                className={cn(
                  audioStatus.enabled
                    ? audioStatus.state === 'error'
                      ? 'text-destructive'
                      : 'text-success'
                    : 'text-muted-foreground',
                )}
              />
              <span>
                {audioStatus.enabled
                  ? audioStatus.state === 'starting'
                    ? '声音连接中…'
                    : audioStatus.state === 'error'
                      ? '声音异常 · 关闭'
                      : '声音已开启'
                  : '开启声音'}
              </span>
            </Button>
          )}
          <Tooltip label="将本地剪贴板文本发送到远程设备">
            <Button
              kind="quiet"
              size="icon"
              aria-label="发送剪贴板"
              disabled={state !== 'connected'}
              onClick={() => void handleClipboardPush()}
              className="size-7"
            >
              <Icon name="export" size={14} />
            </Button>
          </Tooltip>
          <Tooltip label="读取远程设备剪贴板文本到本地">
            <Button
              kind="quiet"
              size="icon"
              aria-label="读取剪贴板"
              disabled={state !== 'connected'}
              onClick={handleClipboardPull}
              className="size-7"
            >
              <Icon name="copy" size={14} />
            </Button>
          </Tooltip>
          <Tooltip label="保存当前画面截图">
            <Button
              kind="quiet"
              size="icon"
              aria-label="截图"
              disabled={!hasFrame}
              onClick={handleScreenshot}
              className="size-7"
            >
              <DesktopSvgIcon name="camera" size={14} />
            </Button>
          </Tooltip>
          <span className="session-separator" aria-hidden="true" />
          <DesktopScaleControl mode={scaleMode} onChange={handleScaleModeChange} />
          <Button
            kind={settingsOpen ? 'secondary' : 'quiet'}
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen((v) => !v)}
            className="h-7 px-2 text-xs"
          >
            <Icon name="settings" size={13} />
            <span>显示与控制</span>
          </Button>
          {onToggleImmersive && (
            <Tooltip label={immersive ? '退出沉浸视图，恢复设备列表' : '沉浸模式：扩大远程画面'}>
              <Button
                kind={immersive ? 'secondary' : 'quiet'}
                onClick={onToggleImmersive}
                className="h-7 px-2 text-xs"
              >
                <span>{immersive ? '退出沉浸' : '沉浸'}</span>
              </Button>
            </Tooltip>
          )}
          <Tooltip label={isFullscreen ? '退出全屏' : '全屏显示'}>
            <Button kind="quiet" size="icon" aria-label="全屏" onClick={handleFullscreen} className="size-7">
              <DesktopSvgIcon name={isFullscreen ? 'minimize' : 'maximize'} size={14} />
            </Button>
          </Tooltip>
          {state === 'connected' || state === 'connecting' ? (
            <Button
              kind="quiet"
              className="h-7 px-2 text-xs text-destructive-text hover:bg-surface-destructive"
              onClick={() => {
                releaseAllKeys();
                setDisconnected(true);
                clipboard.stop();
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
          ) : (
            <Button
              onClick={() => {
                setDisconnected(false);
                setConnectSeq((s) => s + 1);
              }}
              className="h-7 px-2 text-xs"
            >
              <Icon name="refresh" size={13} />
              <span>连接</span>
            </Button>
          )}
        </div>
      </div>

      {/* Row 2: RDev Collapsible Display & Control Options Panel */}
      {settingsOpen && (
        <div
          data-desktop-options-panel=""
          className="flex max-h-[38vh] flex-wrap items-center gap-x-3.5 gap-y-2 overflow-auto border-b border-border-seam bg-background px-3.5 py-2.5 text-xs"
        >
          {/* Source selector */}
          {sourceSelectOptions.length > 0 && (
            <SingleSelect
              label="画面来源"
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

          {/* Weylus primary controls (aligned with RDev Desktop.tsx) */}
          {protocol === 'weylus' && (
            <>
              <SingleSelect
                label="视频编码"
                layout="inline"
                size="compact"
                value={settings.encoder}
                options={weylusEncoders}
                onValueChange={(encoder) => updateSettings({ encoder })}
              />
              <Button
                kind="quiet"
                disabled={state !== 'connected'}
                onClick={() => sendRaw('GetCapturableList')}
                className="h-7 px-2 text-xs"
              >
                <Icon name="refresh" size={12} />
                <span>刷新来源</span>
              </Button>
              <Button
                kind={settings.gpuAdvancedOpen ? 'secondary' : 'quiet'}
                aria-expanded={settings.gpuAdvancedOpen}
                onClick={() => updateSettings({ gpuAdvancedOpen: !settings.gpuAdvancedOpen })}
                className="h-7 px-2 text-xs"
              >
                <span>高级</span>
              </Button>
            </>
          )}

          {protocol === 'airhand' && (
            <AirhandControls
              quality={airhandQuality}
              maxFps={airhandMaxFps}
              connected={state === 'connected'}
              update={(patch) => setAirhandQuality((current) => ({ ...current, ...patch }))}
              onRequestKeyframe={() => airhandApiRef.current?.requestKeyframe()}
            />
          )}
          {protocol === 'mjpeg' && (
            <>
              <SingleSelect
                label="模式"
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
                  max={240}
                  value={fpsDraft}
                  onChange={(e) => setFpsDraft(e.target.value)}
                  onBlur={() => {
                    const clamped = clampInt(fpsDraft, 1, 240, settings.fps);
                    setFpsDraft(String(clamped));
                    if (clamped !== settings.fps) updateSettings({ fps: clamped });
                  }}
                  className="h-7 w-16 px-2 text-xs tabular-nums"
                />
              </label>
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
              <fieldset
                disabled={settings.mode !== 'manual'}
                className={cn(
                  'm-0 flex flex-wrap items-center gap-2.5 border-0 p-0',
                  settings.mode !== 'manual' && 'opacity-45',
                )}
              >
                <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                  <span>最大宽</span>
                  <Input
                    type="number"
                    min={0}
                    max={15360}
                    placeholder="0"
                    value={maxWidthDraft}
                    onChange={(e) => setMaxWidthDraft(e.target.value)}
                    onBlur={() => {
                      const clamped = clampInt(maxWidthDraft, 0, 15360, settings.maxWidth);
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
                    max={8640}
                    placeholder="0"
                    value={maxHeightDraft}
                    onChange={(e) => setMaxHeightDraft(e.target.value)}
                    onBlur={() => {
                      const clamped = clampInt(maxHeightDraft, 0, 8640, settings.maxHeight);
                      setMaxHeightDraft(String(clamped));
                      if (clamped !== settings.maxHeight) updateSettings({ maxHeight: clamped });
                    }}
                    className="h-7 w-20 px-2 text-xs tabular-nums"
                  />
                </label>
              </fieldset>
            </>
          )}

          {/* Core RDev control switches */}
          <InlineSwitch
            label="控制"
            checked={settings.control && (protocol !== 'mjpeg' || !meta?.viewOnly)}
            disabled={protocol === 'mjpeg' && Boolean(meta?.viewOnly)}
            onChange={(control) => {
              updateSettings({ control });
              if (control) {
                const target = protocol === 'weylus' ? overlayRef.current : protocol === 'airhand' ? airhandApiRef.current?.canvas : canvasRef.current;
                target?.focus({ preventScroll: true });
              }
            }}
          />

          {protocol !== 'airhand' && (
            <>
              <InlineSwitch
                label="显示光标"
                checked={settings.showCursor}
                onChange={(showCursor) => updateSettings({ showCursor })}
              />

              <InlineSwitch
                label="锁定指针"
                title="点击画布锁定指针，按 Esc 释放；远端光标跟随相对移动。"
                checked={settings.pointerLock}
                onChange={(pointerLock) =>
                  updateSettings({
                    pointerLock,
                    ...(pointerLock ? { globalMouse: false } : {}),
                  })
                }
              />

              <InlineSwitch
                label="整页鼠标"
                title="鼠标在页面任意位置移动都会驱动远端光标，不再限制在画布内。"
                checked={settings.globalMouse}
                onChange={(globalMouse) =>
                  updateSettings({
                    globalMouse,
                    ...(globalMouse ? { pointerLock: false } : {}),
                  })
                }
              />

              <InlineSwitch
                label="防休眠"
                title="远程协助期间阻止受管设备息屏或进入休眠"
                checked={sessionOpts.preventSleep}
                onChange={(preventSleep) => updateSessionOpts({ preventSleep })}
              />

              <InlineSwitch
                label="断开锁屏"
                title="远程会话断开后自动锁定受管设备桌面"
                checked={sessionOpts.lockOnDisconnect}
                onChange={(lockOnDisconnect) => updateSessionOpts({ lockOnDisconnect })}
              />
            </>
          )}

          <SingleSelect
            label="视图"
            layout="inline"
            size="compact"
            value={scaleMode}
            options={[
              { value: 'fit', label: '等比缩放' },
              { value: 'fill', label: '拉伸铺满' },
              { value: 'actual', label: '原始 1:1' },
            ]}
            onValueChange={(v) => handleScaleModeChange(v as DesktopScaleMode)}
          />

          {protocol !== 'airhand' && (
            <>
              <SingleSelect
                label="剪贴板同步"
                layout="inline"
                size="compact"
                disabled={!clipCaps}
                value={settings.clipboardMode}
                options={[
                  { value: 'off', label: '关闭' },
                  { value: 'remote-to-local', label: '远程 → 本地' },
                  { value: 'local-to-remote', label: '本地 → 远程' },
                  { value: 'bidirectional', label: '双向' },
                ]}
                onValueChange={(clipboardMode) => updateSettings({ clipboardMode })}
              />

              {clipStatus && (
                <span className="max-w-56 truncate text-2xs text-muted-foreground" title={clipStatus}>
                  {clipStatus}
                </span>
              )}
            </>
          )}

          {/* Special Key Combos */}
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

          {/* RDev GPU Advanced Options Row */}
          {protocol === 'weylus' && settings.gpuAdvancedOpen && (
            <div
              data-desktop-gpu-advanced=""
              className="flex w-full flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-border-seam pt-2"
            >
              <InlineSwitch
                label="视频"
                checked={settings.gpuEnableVideo}
                onChange={(gpuEnableVideo) => updateSettings({ gpuEnableVideo })}
              />
              <InlineSwitch
                label="低延迟"
                checked={settings.lowLatency}
                onChange={(lowLatency) => updateSettings({ lowLatency })}
              />
              <InlineSwitch
                label="拉伸"
                checked={settings.gpuStretch}
                onChange={(gpuStretch) => updateSettings({ gpuStretch })}
              />
              <InlineSwitch
                label="鼠标"
                checked={settings.gpuEnableMouse}
                onChange={(gpuEnableMouse) => updateSettings({ gpuEnableMouse })}
              />
              <InlineSwitch
                label="手写笔"
                checked={settings.gpuEnablePen}
                onChange={(gpuEnablePen) => updateSettings({ gpuEnablePen })}
              />
              <InlineSwitch
                label="触控"
                checked={settings.gpuEnableTouch}
                onChange={(gpuEnableTouch) => updateSettings({ gpuEnableTouch })}
              />

              <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                <span>分辨率</span>
                <input
                  type="range"
                  aria-label="分辨率"
                  min={0}
                  max={4}
                  step={0.05}
                  value={settings.gpuScale}
                  onChange={(e) =>
                    updateSettings({ gpuScale: clampFloat(e.target.value, 0, 4, 1.5) })
                  }
                  onPointerUp={() => sendWeylusConfig()}
                  onKeyUp={() => sendWeylusConfig()}
                  className="w-24 accent-primary"
                />
                <output className="min-w-16 font-mono text-2xs text-foreground tabular-nums">
                  {gpuScaleLabel}
                </output>
              </label>

              <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                <span>帧率</span>
                <input
                  type="range"
                  aria-label="GPU 帧率"
                  min={0}
                  max={240}
                  step={1}
                  value={settings.gpuFrameRate}
                  onChange={(e) =>
                    updateSettings({ gpuFrameRate: clampInt(e.target.value, 0, 240, 60) })
                  }
                  onPointerUp={() => sendWeylusConfig()}
                  onKeyUp={() => sendWeylusConfig()}
                  className="w-24 accent-primary"
                />
                <output className="min-w-10 font-mono text-2xs text-foreground tabular-nums">
                  {settings.gpuFrameRate}
                </output>
              </label>

              <SingleSelect
                label="鼠标输入"
                layout="inline"
                size="compact"
                value={settings.pointerBackend}
                options={weylusPointerOpts}
                onValueChange={(pointerBackend) => updateSettings({ pointerBackend })}
              />

              <SingleSelect
                label="键盘输入"
                layout="inline"
                size="compact"
                value={settings.keyboardBackend}
                options={weylusKeyboardOpts}
                onValueChange={(keyboardBackend) => updateSettings({ keyboardBackend })}
              />

              <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                <span>最小压感</span>
                <input
                  type="range"
                  aria-label="最小压感"
                  min={0}
                  max={1}
                  step={0.01}
                  value={settings.gpuMinPressure}
                  onChange={(e) =>
                    updateSettings({ gpuMinPressure: clampFloat(e.target.value, 0, 1, 0) })
                  }
                  className="w-24 accent-primary"
                />
                <output className="min-w-8 font-mono text-2xs text-foreground tabular-nums">
                  {Math.round(settings.gpuMinPressure * 100)}%
                </output>
              </label>
            </div>
          )}
        </div>
      )}

      {errorMsg && hasFrame && (
        <div className="border-b border-border-seam bg-surface-destructive px-3.5 py-2 text-xs text-destructive-text">
          {errorMsg}
        </div>
      )}

      {clipFileOffer && clipFileOffer.files.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam bg-surface-recessed px-3.5 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Badge pill tone="info">远程剪贴板文件</Badge>
            {clipFileOffer.files.slice(0, 4).map((f) => (
              <Button
                key={f.name}
                kind="secondary"
                className="h-6 px-2 text-[11px]"
                disabled={Boolean(f.isDir)}
                onClick={() => handlePullClipboardFile(f.name)}
              >
                <Icon name="download" size={11} />
                <span>{f.name}</span>
              </Button>
            ))}
          </div>
          <Button
            kind="quiet"
            className="h-6 px-2 text-[11px]"
            onClick={() => {
              clipFileOfferRef.current.clear();
              setClipFileOffer(null);
            }}
          >
            忽略
          </Button>
        </div>
      )}

      {/* Stage: Weylus <video> + input overlay OR MJPEG <canvas> */}
      <div
        ref={stageRef}
        tabIndex={protocol === 'weylus' ? -1 : 0}
        aria-label="远程桌面画布"
        onBlur={protocol === 'mjpeg' ? releaseAllKeys : undefined}
        onKeyDown={
          protocol === 'mjpeg'
            ? (e) => {
                if (!controlling) return;
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                e.preventDefault();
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
            : undefined
        }
        onKeyUp={
          protocol === 'mjpeg'
            ? (e) => {
                if (!controlling) return;
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                e.preventDefault();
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
            : undefined
        }
        className={cn(
          'relative flex min-h-0 flex-1 select-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          isFullscreen ? 'bg-black p-0' : 'bg-surface-recessed p-2 sm:p-3',
          protocol === 'weylus' || protocol === 'airhand'
            ? 'flex-col items-stretch justify-start overflow-hidden'
            : cn(
                'overflow-auto',
                scaleMode === 'actual'
                  ? 'items-start justify-start'
                  : 'items-center justify-center',
              ),
        )}
      >
        <DesktopFullscreenBar
          visible={isFullscreen}
          deviceName={device.name}
          frameLine={frameLine}
          controlling={controlling}
          onToggleControl={() => updateSettings({ control: !settings.control })}
          scaleMode={scaleMode}
          onScaleModeChange={handleScaleModeChange}
          showAudio={protocol === 'airhand'}
          audioEnabled={audioStatus.enabled}
          audioDisabled={state !== 'connected' || !audioAllowed || !audioStatus.available}
          onToggleAudio={() => airhandApiRef.current?.setAudio(!audioStatus.enabled)}
          showKeyframe={protocol === 'airhand'}
          onRequestKeyframe={() => airhandApiRef.current?.requestKeyframe()}
          shortcuts={SPECIAL_KEYS.map((combo) => ({
            label: combo.label,
            onTrigger: () => sendSpecialKeyCombo(combo),
          }))}
          onPushClipboard={() => void handleClipboardPush()}
          onPullClipboard={handleClipboardPull}
          onScreenshot={handleScreenshot}
          hasFrame={hasFrame}
          connected={state === 'connected'}
          onExitFullscreen={handleFullscreen}
          onDisconnect={() => {
            releaseAllKeys();
            setDisconnected(true);
            clipboard.stop();
            closeWeylusVideo();
            try {
              wsRef.current?.close();
            } catch {
              /* ignore */
            }
            setState('closed');
            if (document.fullscreenElement) {
              void document.exitFullscreen?.();
            }
          }}
        />
        {!hasFrame && (isOfflineIdle || state === 'error' || state === 'closed') && (
          <div
            role="status"
            className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-surface-recessed-solid p-6 text-center"
          >
            <div className="flex size-11 items-center justify-center rounded-xl border border-border-seam bg-card text-muted-foreground">
              <Icon name="monitor" size={20} />
            </div>
            <div className="max-w-md space-y-1">
              <div className="text-sm font-medium text-foreground">
                {isOfflineIdle
                  ? '目标设备当前离线'
                  : state === 'error'
                    ? '远程桌面连接异常'
                    : '远程桌面已断开'}
              </div>
              <p className="text-xs text-muted-foreground">
                {isOfflineIdle
                  ? '等待受管终端重新上线后将自动建立连接，也可以直接发送局域网唤醒指令。'
                  : errorMsg || '点击下方按钮重新建立远程桌面会话。'}
              </p>
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
              {isOfflineIdle && (
                <Button
                  kind="primary"
                  disabled={wolPending || !token}
                  onClick={() => void handleWakeOnLan()}
                  className="h-8 px-3 text-xs"
                >
                  <Icon name="signal" size={13} />
                  <span>{wolPending ? '唤醒指令发送中…' : '远程唤醒 (WOL)'}</span>
                </Button>
              )}
              <Button
                kind={isOfflineIdle ? 'secondary' : 'primary'}
                onClick={() => {
                  setErrorMsg('');
                  setDisconnected(false);
                  setConnectSeq((s) => s + 1);
                }}
                className="h-8 px-3 text-xs"
              >
                <Icon name="refresh" size={13} />
                <span>{isOfflineIdle ? '立即重试' : '重新连接'}</span>
              </Button>
            </div>
          </div>
        )}
        {protocol === 'airhand' && !hasFrame && state === 'connecting' && (
          <div
            role="status"
            className="absolute inset-0 z-10 flex items-center justify-center bg-surface-recessed p-4 text-center text-sm text-muted-foreground"
          >
            <span className="ao-shimmer-text">正在建立 Airhand 桌面通道…</span>
          </div>
        )}
        {protocol === 'airhand' && !disconnected && airhandWsUrl && token && (
          <AirhandDesktopStage
            wsUrl={airhandWsUrl}
            token={token}
            controlEnabled={settings.control && hasFrame}
            fit={scaleMode}
            fullscreen={isFullscreen}
            quality={airhandQuality}
            selectedDisplay={selectedSource || 'auto'}
            onConnected={() => {
              setState('connected');
              setHasFrame(true);
            }}
            onDisconnected={() => {
              setHasFrame(false);
              setAirhandWsUrl('');
              setState('closed');
            }}
            onFallbackRequired={(reason) => {
              setAirhandWsUrl('');
              if (!allowSessionSwitch) {
                setErrorMsg(reason);
                setState('error');
                setHasFrame(false);
                return;
              }
              appToast.warning(`${reason}，正在自动回退协议`);
              const fallback: DesktopProtocol = supportedProtocols.includes('weylus')
                ? 'weylus'
                : 'mjpeg';
              setRequestedProtocol(fallback);
              if (fallback === 'mjpeg') setForceMjpeg(true);
              setConnectSeq((n) => n + 1);
            }}
            onAudioStatus={setAudioStatus}
            onDisplays={(displays) => setAirhandDisplays(displays)}
            onStats={(st) => {
              setAirhandStats(st);
            }}
            onClipboard={(text) => {
              if (!manualClipPullRef.current) return;
              manualClipPullRef.current = false;
              if (navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(text).catch(() => {});
              }
            }}
            onReadyApi={(api) => {
              airhandApiRef.current = api;
            }}
          />
        )}
        {protocol === 'weylus' && (
          <WeylusDesktopStage
            viewerRef={viewerRef}
            videoRef={videoRef}
            overlayRef={overlayRef}
            hasFrame={hasFrame}
            controlling={controlling}
            showCursor={settings.showCursor}
            objectFit={gpuObjectFit}
            state={state}
            errorMsg={errorMsg}
            disconnected={disconnected}
            onVideoDims={setVideoDims}
          />
        )}
        <MjpegDesktopStage
          active={protocol === 'mjpeg'}
          canvasRef={canvasRef}
          stageRef={stageRef}
          lastMoveSentRef={lastMoveSentRef}
          hasFrame={hasFrame}
          fit={scaleMode}
          controlling={controlling}
          showCursor={settings.showCursor}
          remoteCssCursor={remoteCssCursor}
          state={state}
          errorMsg={errorMsg}
          disconnected={disconnected}
          mapPointerCoords={mapPointerCoords}
          sendInput={sendInput}
        />
      </div>
    </Card>
  );
}
