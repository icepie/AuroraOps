import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';
import { getDevices } from '../../api/operations';
import { OsIcon } from '../../components/bb/os-icon';
import { PageContent, PageHeader, PageShell, SingleSelect } from '../../components/patterns';
import {
  appToast,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Icon,
  Input,
  SegmentedControl,
  cn,
} from '../../components/ui';
import { useSession } from '../../state/session';
import { useBranding } from '../settings/branding';
import { ServerFilePickerDialog } from '../serverfiles/ServerFilePickerDialog';
import { overlayDeviceStatuses } from './status-stream';
import { useDeviceStatus } from './use-device-status';
import {
  DEFAULT_WATERMARK_CONFIG,
  WATERMARK_VARIABLES,
  hasDynamicWatermarkVars,
  renderWatermarkedWallpaper,
  resolveWatermarkPreviewText,
  type WallpaperWatermarkConfig,
  type WatermarkMode,
} from './wallpaper-watermark';
import { AdminDialog, FormActions } from '../admin/AdminDialog';

type FitMode = 'fill' | 'fit' | 'stretch' | 'center' | 'tile';

interface WallpaperPushResult {
  deviceId: number;
  deviceName: string;
  ok: boolean;
  message: string;
}

interface WallpaperPolicy {
  id: number;
  serverFilePath: string;
  fit: FitMode;
  watermarkJson?: string;
  autoOnEnroll: boolean;
  autoOnOnline: boolean;
  enforceEnabled: boolean;
  enforceIntervalMin: number;
  lastEnforceAt?: string;
  lastEnforceSummary?: string;
  version: number;
  updatedBy?: string;
  updatedAt?: string;
}

interface WallpaperDeviceStatus {
  deviceId: number;
  policyVersion: number;
  status: string;
  message: string;
  currentPath: string;
  driftStatus: 'matched' | 'drifted' | 'unknown' | 'pending' | string;
  checkedAt?: string;
}

interface WallpaperPreset {
  id: number;
  name: string;
  description: string;
  serverFilePath: string;
  fit: FitMode;
  watermarkJson?: string;
  autoOnEnroll: boolean;
  autoOnOnline: boolean;
  updatedBy?: string;
  updatedAt?: string;
}

const FIT_MODES: Array<{ value: FitMode; label: string; desc: string }> = [
  { value: 'fill', label: '填充（推荐）', desc: '等比缩放铺满全屏，无黑边' },
  { value: 'fit', label: '适应屏幕', desc: '完整显示画面，边缘留黑' },
  { value: 'stretch', label: '拉伸铺满', desc: '强制拉伸至屏幕宽高' },
  { value: 'center', label: '居中显示', desc: '按原图尺寸居中展示' },
  { value: 'tile', label: '平铺', desc: '重复平铺铺满桌面' },
];

const WATERMARK_ANCHORS: Array<{ label: string; xPct: number; yPct: number }> = [
  { label: '左上', xPct: 14, yPct: 14 },
  { label: '右上', xPct: 86, yPct: 14 },
  { label: '居中', xPct: 50, yPct: 50 },
  { label: '左下', xPct: 14, yPct: 84 },
  { label: '右下', xPct: 86, yPct: 84 },
];

const WATERMARK_COLORS = ['#ffffff', '#0f172a', '#38bdf8', '#facc15', '#f43f5e'];

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function WallpaperSettingsPage() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const branding = useBranding();
  const queryClient = useQueryClient();

  const [file, setFile] = useState<File | null>(null);
  const [serverFilePath, setServerFilePath] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [imageDims, setImageDims] = useState<{ w: number; h: number } | null>(null);
  const [fit, setFit] = useState<FitMode>('fill');
  const [dragging, setDragging] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);

  // Auto-apply policy toggles, periodic enforcement & named presets
  const [autoOnEnroll, setAutoOnEnroll] = useState(false);
  const [autoOnOnline, setAutoOnOnline] = useState(false);
  const [enforceEnabled, setEnforceEnabled] = useState(false);
  const [enforceIntervalMin, setEnforceIntervalMin] = useState(30);
  const [policyHydrated, setPolicyHydrated] = useState(false);
  const [activePresetId, setActivePresetId] = useState<number | null>(null);
  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [presetDesc, setPresetDesc] = useState('');

  const policyQ = useQuery({
    queryKey: ['ops-wallpaper-policy'],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      createApiClient(window.location.href)<WallpaperPolicy>('/opsDevice/wallpaperPolicy', {
        token,
        signal,
      }),
  });

  const presetsQ = useQuery({
    queryKey: ['ops-wallpaper-presets'],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      createApiClient(window.location.href)<{ list: WallpaperPreset[] }>(
        '/opsDevice/wallpaperPresets',
        { token, signal },
      ),
  });

  const statusQ = useQuery({
    queryKey: ['ops-wallpaper-status'],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      createApiClient(window.location.href)<{ list: WallpaperDeviceStatus[] }>(
        '/opsDevice/wallpaperStatus',
        { token, signal },
      ),
  });

  const statusByDeviceId = useMemo(() => {
    const m = new Map<number, WallpaperDeviceStatus>();
    for (const s of statusQ.data?.list ?? []) {
      m.set(s.deviceId, s);
    }
    return m;
  }, [statusQ.data?.list]);

  useEffect(() => {
    if (!policyQ.data || policyHydrated) return;
    setAutoOnEnroll(Boolean(policyQ.data.autoOnEnroll));
    setAutoOnOnline(Boolean(policyQ.data.autoOnOnline));
    setEnforceEnabled(Boolean(policyQ.data.enforceEnabled));
    if (policyQ.data.enforceIntervalMin && policyQ.data.enforceIntervalMin >= 5) {
      setEnforceIntervalMin(policyQ.data.enforceIntervalMin);
    }
    if (policyQ.data.fit) {
      setFit(policyQ.data.fit);
    }
    if (policyQ.data.serverFilePath && !serverFilePath && !file) {
      setServerFilePath(policyQ.data.serverFilePath);
    }
    if (policyQ.data.watermarkJson) {
      try {
        const parsed = JSON.parse(policyQ.data.watermarkJson) as Partial<WallpaperWatermarkConfig>;
        setWm((prev) => ({
          ...prev,
          ...parsed,
          // Never restore stale ephemeral blob: URLs across reloads
          logoUrl: parsed.logoUrl && !parsed.logoUrl.startsWith('blob:') ? parsed.logoUrl : prev.logoUrl,
        }));
      } catch {
        // ignore invalid saved watermark JSON
      }
    }
    setPolicyHydrated(true);
  }, [policyQ.data, policyHydrated, serverFilePath, file]);

  // Watermark Studio state
  const [wm, setWm] = useState<WallpaperWatermarkConfig>(() => ({
    ...DEFAULT_WATERMARK_CONFIG,
  }));
  const [wmDragging, setWmDragging] = useState(false);
  const [compositing, setCompositing] = useState(false);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [deviceSearch, setDeviceSearch] = useState('');
  const [osFilter, setOsFilter] = useState<'all' | 'windows' | 'linux'>('all');
  const [driftFilter, setDriftFilter] = useState<'all' | 'drifted' | 'matched' | 'online'>('all');
  const [workspaceTab, setWorkspaceTab] = useState<'studio' | 'policy' | 'rollout'>('studio');
  const [results, setResults] = useState<WallpaperPushResult[]>([]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const monitorRef = useRef<HTMLDivElement>(null);

  const devicesQ = useQuery({
    queryKey: ['ops-devices-all-for-wallpaper'],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      getDevices(token, { name: '', status: '', groupId: '', page: 1, pageSize: 500 }, signal),
  });

  const rawDevices = devicesQ.data?.list ?? [];
  const live = useDeviceStatus(token, window.location.href, rawDevices.map((d) => d.id));
  const devices = useMemo(() => overlayDeviceStatuses(rawDevices, live), [rawDevices, live]);

  // Clean up object URLs on change/unmount
  useEffect(() => {
    return () => {
      if (previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  // Load authenticated blob preview when selecting a wallpaper from Server Files
  useEffect(() => {
    if (!serverFilePath || !token) return;
    let cancelled = false;
    let createdUrl = '';
    (async () => {
      try {
        const res = await fetch(
          `/admin/serverFiles/download?path=${encodeURIComponent(serverFilePath)}`,
          { headers: { Authorization: `Bearer ${token}` }, credentials: 'same-origin' },
        );
        if (!res.ok || cancelled) return;
        const blob = await res.blob();
        if (cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setPreviewUrl(createdUrl);
      } catch {
        // ignore preview load failure
      }
    })();
    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [serverFilePath, token]);

  const uploadToServerWallpaperDir = async (f: File, subDir = '壁纸'): Promise<string | null> => {
    try {
      const form = new FormData();
      form.set('path', subDir);
      form.set('file', f);
      const res = await fetch('/admin/serverFiles/upload', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        credentials: 'same-origin',
      });
      const json = (await res.json()) as { code: number; data?: { path?: string } };
      if (res.ok && json.code === 0) {
        return json.data?.path || `${subDir}/${f.name}`;
      }
    } catch {
      // ignore
    }
    return null;
  };

  const applyLocalFile = async (f: File) => {
    const isImage =
      f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name);
    if (!isImage) {
      appToast.error('请选择图片文件（PNG / JPG / WebP / BMP）');
      return;
    }
    setImageDims(null);
    setPreviewUrl(URL.createObjectURL(f));
    setUploadingFile(true);
    try {
      const storedPath = await uploadToServerWallpaperDir(f);
      if (storedPath) {
        setServerFilePath(storedPath);
        setFile(null);
        appToast.success(`已归档至服务端文件「${storedPath}」`);
        return;
      }
    } finally {
      setUploadingFile(false);
    }
    setFile(f);
    setServerFilePath('');
  };

  const clearWallpaper = () => {
    setFile(null);
    setServerFilePath('');
    setPreviewUrl('');
    setImageDims(null);
  };

  const watermarkActive =
    wm.mode !== 'off' &&
    Boolean(previewUrl) &&
    ((wm.mode === 'text' && wm.text.trim().length > 0) ||
      (wm.mode === 'logo' && Boolean(wm.logoUrl)) ||
      (wm.mode === 'both' && (wm.text.trim().length > 0 || Boolean(wm.logoUrl))));

  const handleDownloadWatermarkedPreview = async () => {
    if (!previewUrl || !watermarkActive) return;
    setCompositing(true);
    try {
      const baseName = file?.name || serverFilePath.split('/').pop() || 'wallpaper.png';
      const composited = await renderWatermarkedWallpaper(previewUrl, baseName, wm);
      const url = URL.createObjectURL(composited);
      const a = document.createElement('a');
      a.href = url;
      a.download = composited.name;
      a.click();
      URL.revokeObjectURL(url);
      appToast.success('已导出带水印预览图（不会写入服务端文件库）');
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '合成水印失败');
    } finally {
      setCompositing(false);
    }
  };

  const buildWatermarkJsonPayload = () =>
    JSON.stringify({
      ...wm,
      logoUrl: wm.logoUrl.startsWith('blob:') ? '' : wm.logoUrl,
    });

  const applyPresetToStudio = (preset: WallpaperPreset) => {
    setActivePresetId(preset.id);
    setPresetName(preset.name);
    setPresetDesc(preset.description || '');
    setServerFilePath(preset.serverFilePath || '');
    setFile(null);
    setFit((preset.fit || 'fill') as FitMode);
    setAutoOnEnroll(Boolean(preset.autoOnEnroll));
    setAutoOnOnline(Boolean(preset.autoOnOnline));
    if (preset.watermarkJson) {
      try {
        const parsed = JSON.parse(preset.watermarkJson) as Partial<WallpaperWatermarkConfig>;
        setWm({
          ...DEFAULT_WATERMARK_CONFIG,
          ...parsed,
          logoUrl: parsed.logoUrl && !parsed.logoUrl.startsWith('blob:') ? parsed.logoUrl : '',
        });
      } catch {
        setWm({ ...DEFAULT_WATERMARK_CONFIG });
      }
    } else {
      setWm({ ...DEFAULT_WATERMARK_CONFIG });
    }
    appToast.success(`已载入壁纸预设「${preset.name}」`);
  };

  const savePresetMutation = useMutation({
    mutationFn: async () => {
      let targetPath = serverFilePath;
      if (!targetPath && file) {
        const archived = await uploadToServerWallpaperDir(file);
        if (archived) {
          targetPath = archived;
          setServerFilePath(archived);
          setFile(null);
        }
      }
      if (!targetPath) {
        throw new Error('请先上传或选择壁纸图片');
      }
      return createApiClient(window.location.href)<WallpaperPreset>('/opsDevice/wallpaperPresets/save', {
        method: 'POST',
        token,
        body: {
          id: activePresetId ?? 0,
          name: presetName.trim(),
          description: presetDesc.trim(),
          serverFilePath: targetPath,
          fit,
          watermarkJson: buildWatermarkJsonPayload(),
          autoOnEnroll,
          autoOnOnline,
        },
      });
    },
    onSuccess: async (saved) => {
      setActivePresetId(saved.id);
      setPresetModalOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-presets'] });
      await queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-policy'] });
      appToast.success(`已保存壁纸预设「${saved.name}」`);
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '保存预设失败'),
  });

  const deletePresetMutation = useMutation({
    mutationFn: (id: number) =>
      createApiClient(window.location.href)(`/opsDevice/wallpaperPresets/${id}/delete`, {
        method: 'POST',
        token,
      }),
    onSuccess: async (_, id) => {
      if (activePresetId === id) setActivePresetId(null);
      await queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-presets'] });
      appToast.success('已删除壁纸预设');
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '删除预设失败'),
  });

  const savePolicyMutation = useMutation({
    mutationFn: async () => {
      let targetPath = serverFilePath;
      if (!targetPath && file) {
        const archived = await uploadToServerWallpaperDir(file);
        if (archived) {
          targetPath = archived;
          setServerFilePath(archived);
          setFile(null);
        }
      }
      if ((autoOnEnroll || autoOnOnline || enforceEnabled) && !targetPath) {
        throw new Error('请先上传或从服务端文件库选择一张壁纸，再开启自动/定时壁纸策略');
      }
      return createApiClient(window.location.href)<WallpaperPolicy>('/opsDevice/wallpaperPolicy', {
        method: 'POST',
        token,
        body: {
          serverFilePath: targetPath,
          fit,
          watermarkJson: buildWatermarkJsonPayload(),
          autoOnEnroll,
          autoOnOnline,
          enforceEnabled,
          enforceIntervalMin,
        },
      });
    },
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-policy'] });
      if (saved.autoOnEnroll || saved.autoOnOnline || saved.enforceEnabled) {
        appToast.success('已保存壁纸设置与自动/定时巡检策略');
      } else {
        appToast.success('已保存壁纸设置，下次打开将自动恢复');
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '保存壁纸设置失败'),
  });

  const checkNowMutation = useMutation({
    mutationFn: (autoRestore: boolean) =>
      createApiClient(window.location.href)<{
        checked: number;
        matched: number;
        restored: number;
        failed: number;
      }>('/opsDevice/wallpaperCheck', {
        method: 'POST',
        token,
        body: {
          deviceIds: selectedIds.length > 0 ? selectedIds : undefined,
          autoRestore,
        },
      }),
    onSuccess: async (res, autoRestore) => {
      await queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-status'] });
      await queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-policy'] });
      appToast.success(
        autoRestore
          ? `巡检完成：共 ${res.checked} 台，合规 ${res.matched}，已自动恢复 ${res.restored}${res.failed ? `，失败 ${res.failed}` : ''}`
          : `读取完成：共检查 ${res.checked} 台在线设备，合规 ${res.matched} 台`,
      );
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '巡检设备壁纸失败'),
  });

  const pushMutation = useMutation({
    mutationFn: async (targetIds: number[]) => {
      let pushFile = file;
      let pushServerPath = serverFilePath;
      const isDynamic = watermarkActive && hasDynamicWatermarkVars(wm.text);

      // Static watermark without dynamic variables can be composited client-side if no server logo path;
      // Dynamic watermarks ({deviceName} etc.) are sent as watermarkJson so the server renders per-device!
      let sendWatermarkJson = '';
      if (watermarkActive) {
        if (isDynamic || wm.mode === 'text' || wm.logoServerFilePath) {
          sendWatermarkJson = buildWatermarkJsonPayload();
        } else if (previewUrl) {
          const baseName = file?.name || serverFilePath.split('/').pop() || 'wallpaper.png';
          const composited = await renderWatermarkedWallpaper(previewUrl, baseName, wm);
          // Send composited wallpaper directly to /batchWallpaper so the server stages it
          // in its dedicated internal storage/wallpapers/ directory rather than Server File Manager.
          pushFile = composited;
          pushServerPath = '';
        }
      }

      const form = new FormData();
      form.set('deviceIds', JSON.stringify(targetIds));
      form.set('fit', fit);
      if (sendWatermarkJson) {
        form.set('watermarkJson', sendWatermarkJson);
      }
      if (pushFile) {
        form.set('file', pushFile);
      } else if (pushServerPath) {
        form.set('serverFilePath', pushServerPath);
      } else {
        throw new Error('请先选择壁纸图片');
      }
      const res = await fetch('/admin/opsDevice/batchWallpaper', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        credentials: 'same-origin',
      });
      const json = (await res.json()) as {
        code: number;
        message?: string;
        data?: {
          total: number;
          succeeded: number;
          failed: number;
          results: WallpaperPushResult[];
        };
      };
      if (!res.ok || json.code !== 0 || !json.data) {
        throw new Error(json.message || '下发壁纸失败');
      }
      // Persist last pushed wallpaper & watermark rules so reopening the page restores them automatically
      if (pushServerPath) {
        try {
          await createApiClient(window.location.href)('/opsDevice/wallpaperPolicy', {
            method: 'POST',
            token,
            body: {
              serverFilePath: pushServerPath,
              fit,
              watermarkJson: buildWatermarkJsonPayload(),
              autoOnEnroll,
              autoOnOnline,
            },
          });
          await queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-policy'] });
        } catch {
          // best-effort persist
        }
      }
      return json.data;
    },
    onSuccess: (d) => {
      setResults(d.results);
      if (d.failed === 0) {
        appToast.success(`壁纸下发完成，全部 ${d.succeeded} 台终端已即时生效`);
      } else {
        appToast.warning(`壁纸下发结束：成功 ${d.succeeded} 台，失败 ${d.failed} 台`);
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '下发壁纸失败'),
  });

  // Pointer drag handler for single-mode watermark positioning on the 16:9 monitor
  const updateWatermarkPosFromPointer = (clientX: number, clientY: number) => {
    const el = monitorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = Math.round(Math.min(96, Math.max(4, ((clientX - rect.left) / rect.width) * 100)));
    const yPct = Math.round(Math.min(92, Math.max(6, ((clientY - rect.top) / rect.height) * 100)));
    setWm((prev) => ({ ...prev, xPct, yPct }));
  };

  const handleWatermarkPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (wm.layout !== 'single') return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setWmDragging(true);
    updateWatermarkPosFromPointer(e.clientX, e.clientY);
  };

  const handleWatermarkPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!wmDragging) return;
    e.stopPropagation();
    updateWatermarkPosFromPointer(e.clientX, e.clientY);
  };

  const handleWatermarkPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!wmDragging) return;
    e.stopPropagation();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setWmDragging(false);
  };

  const filteredDevices = useMemo(() => {
    const q = deviceSearch.trim().toLowerCase();
    return devices.filter((d) => {
      const osLower = (d.osName || '').toLowerCase();
      if (osFilter === 'windows' && !osLower.includes('win')) return false;
      if (osFilter === 'linux' && osLower.includes('win')) return false;
      if (q) {
        const hay = `${d.name} ${d.hostname} ${d.ip} ${d.osName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [devices, deviceSearch, osFilter]);

  const toggleDevice = (id: number) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void applyLocalFile(f);
  };

  const failedIds = useMemo(
    () => results.filter((r) => !r.ok).map((r) => r.deviceId),
    [results],
  );
  const succeededCount = useMemo(
    () => results.filter((r) => r.ok).length,
    [results],
  );

  const showWmLogo = (wm.mode === 'logo' || wm.mode === 'both') && Boolean(wm.logoUrl);
  const showWmText = (wm.mode === 'text' || wm.mode === 'both') && wm.text.trim().length > 0;
  const sampleDevice = useMemo(() => {
    if (selectedIds.length > 0) {
      const found = devices.find((d) => d.id === selectedIds[0]);
      if (found) return found;
    }
    return devices.find((d) => d.online) ?? devices[0];
  }, [devices, selectedIds]);
  const previewWatermarkText = useMemo(
    () => resolveWatermarkPreviewText(wm.text, sampleDevice),
    [wm.text, sampleDevice],
  );
  const presets = presetsQ.data?.list ?? [];
  const driftedDevices = useMemo(
    () => devices.filter((d) => statusByDeviceId.get(d.id)?.driftStatus === 'drifted'),
    [devices, statusByDeviceId],
  );
  const matchedCount = useMemo(
    () => devices.filter((d) => statusByDeviceId.get(d.id)?.driftStatus === 'matched').length,
    [devices, statusByDeviceId],
  );
  const onlineCount = useMemo(() => devices.filter((d) => d.online).length, [devices]);
  const rolloutDevices = useMemo(() => {
    if (driftFilter === 'all') return filteredDevices;
    if (driftFilter === 'online') return filteredDevices.filter((d) => d.online);
    return filteredDevices.filter((d) => statusByDeviceId.get(d.id)?.driftStatus === driftFilter);
  }, [filteredDevices, driftFilter, statusByDeviceId]);

  return (
    <PageShell>
      <PageHeader
        title="壁纸设置"
        subtitle="向受管 Windows 与信创（银河麒麟 / UOS / Linux）终端统一下发壁纸与动态水印，支持合规巡检与漂移自动恢复。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              kind="secondary"
              disabled={!file && !serverFilePath}
              onClick={() => {
                if (!activePresetId) {
                  setPresetName('');
                  setPresetDesc('');
                }
                setPresetModalOpen(true);
              }}
            >
              <Icon name="plus" size={14} />
              <span>{activePresetId ? '更新预设' : '存为预设'}</span>
            </Button>
            <Button
              kind="secondary"
              disabled={savePolicyMutation.isPending}
              onClick={() => savePolicyMutation.mutate()}
            >
              <Icon name="check" size={14} />
              <span>{savePolicyMutation.isPending ? '保存中…' : '保存策略'}</span>
            </Button>
            <Button
              kind="primary"
              disabled={(!file && !serverFilePath) || pushMutation.isPending || compositing}
              onClick={() => {
                if (selectedIds.length === 0) {
                  setWorkspaceTab('rollout');
                  appToast.message('请先选择目标终端后再下发壁纸');
                  return;
                }
                setWorkspaceTab('rollout');
                pushMutation.mutate(selectedIds);
              }}
            >
              <Icon name="monitor" size={14} />
              <span>
                {pushMutation.isPending
                  ? '正在合成并下发…'
                  : selectedIds.length > 0
                    ? `立即下发 (${selectedIds.length} 台)`
                    : '选择终端并下发'}
              </span>
            </Button>
          </div>
        }
      />

      <PageContent size="wide" className="space-y-4">
        {/* Compact KPI + 3-Tab Navigation Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-seam bg-card px-4 py-2.5">
          <SegmentedControl<'studio' | 'policy' | 'rollout'>
            ariaLabel="壁纸工作区切换"
            value={workspaceTab}
            onChange={setWorkspaceTab}
            options={[
              { value: 'studio', label: '壁纸与水印工作台' },
              { value: 'policy', label: `合规策略与预设 (${presets.length})` },
              {
                value: 'rollout',
                label: `目标终端与下发 (${selectedIds.length}/${devices.length})`,
              },
            ]}
          />
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge pill tone="positive">
              已合规 {matchedCount}
            </Badge>
            <Badge pill tone={driftedDevices.length > 0 ? 'warning' : 'neutral'}>
              已漂移 {driftedDevices.length}
            </Badge>
            <Badge pill tone="info">
              在线 {onlineCount} / {devices.length}
            </Badge>
          </div>
        </div>

        {/* Saved Wallpaper Presets Strip (shown in Policy tab, or quick bar when switching) */}
        {workspaceTab === 'policy' && presets.length > 0 && (
          <div className="rounded-xl border border-border-seam bg-card px-4 py-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-foreground">壁纸预设 ({presets.length})</span>
                <span className="text-[11px] text-muted-foreground">
                  点击一键载入壁纸、动态水印规则与适配模式
                </span>
              </div>
              {activePresetId && (
                <button
                  type="button"
                  onClick={() => {
                    setActivePresetId(null);
                    setPresetName('');
                    setPresetDesc('');
                  }}
                  className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
                >
                  新建预设模式
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {presets.map((p) => {
                const active = activePresetId === p.id;
                const hasDyn = Boolean(p.watermarkJson && hasDynamicWatermarkVars(p.watermarkJson));
                return (
                  <div
                    key={p.id}
                    className={cn(
                      'group flex items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors',
                      active
                        ? 'border-primary bg-primary/10 text-foreground'
                        : 'border-border-seam bg-surface-recessed hover:border-foreground/25',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => applyPresetToStudio(p)}
                      className="flex cursor-pointer items-center gap-2 text-left"
                    >
                      <Icon name="monitor" size={14} className={active ? 'text-primary' : 'text-muted-foreground'} />
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-foreground">{p.name}</span>
                          {hasDyn && <Badge pill tone="info">动态水印</Badge>}
                          {p.autoOnEnroll && <Badge pill tone="positive">注册自动</Badge>}
                          {p.autoOnOnline && <Badge pill tone="positive">上线自动</Badge>}
                        </div>
                        {p.description && (
                          <p className="text-[10px] text-muted-foreground">{p.description}</p>
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => deletePresetMutation.mutate(p.id)}
                      title="删除预设"
                      className="ml-1 cursor-pointer rounded p-1 text-muted-foreground opacity-60 transition-opacity hover:bg-state-hover hover:text-destructive group-hover:opacity-100"
                    >
                      <Icon name="delete" size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="space-y-4">
          {/* Tab 1: Wallpaper Studio & Live Monitor Preview */}
          <Card className={cn('overflow-hidden', workspaceTab !== 'studio' && 'hidden')}>
            <CardHeader className="border-b border-border-seam py-3">
              <div className="flex w-full flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle className="text-sm">桌面效果预览</CardTitle>
                  {imageDims && (
                    <Badge pill tone="neutral">
                      {imageDims.w} × {imageDims.h}
                    </Badge>
                  )}
                  {file && (
                    <Badge pill tone="info">
                      {file.name} · {formatBytes(file.size)}
                    </Badge>
                  )}
                  {!file && serverFilePath && (
                    <Badge pill tone="info">
                      服务端文件 · {serverFilePath.split('/').pop()}
                    </Badge>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".jpg,.jpeg,.png,.bmp,.webp,image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void applyLocalFile(f);
                      e.currentTarget.value = '';
                    }}
                  />
                  <Button
                    kind="secondary"
                    className="h-8 text-xs"
                    disabled={uploadingFile}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Icon name="plus" size={13} />
                    <span>{uploadingFile ? '上传归档中…' : '上传壁纸到库'}</span>
                  </Button>
                  <Button kind="secondary" className="h-8 text-xs" onClick={() => setPickerOpen(true)}>
                    <Icon name="folder" size={13} />
                    <span>从服务端文件选择</span>
                  </Button>
                  {(file || serverFilePath) && (
                    <Button kind="quiet" className="h-8 px-2 text-xs text-muted-foreground" onClick={clearWallpaper}>
                      清除
                    </Button>
                  )}
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-5 p-5">
              {/* Realistic 16:9 Monitor Bezel with Drag & Drop + Interactive Draggable Watermark */}
              <div className="mx-auto max-w-2xl">
                <div
                  ref={monitorRef}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDragging(false);
                    }
                  }}
                  onDrop={onDrop}
                  onClick={() => {
                    if (!previewUrl) fileInputRef.current?.click();
                  }}
                  className={cn(
                    'relative aspect-video w-full overflow-hidden rounded-2xl border-[6px] border-zinc-800 bg-zinc-950 shadow-xl transition-all select-none',
                    dragging && 'ring-2 ring-primary ring-offset-2 ring-offset-background',
                    !previewUrl && 'cursor-pointer hover:border-zinc-700',
                  )}
                >
                  {previewUrl ? (
                    <>
                      {fit === 'tile' ? (
                        <div
                          className="size-full"
                          style={{
                            backgroundImage: `url(${previewUrl})`,
                            backgroundRepeat: 'repeat',
                            backgroundSize: '180px auto',
                          }}
                        />
                      ) : (
                        <img
                          src={previewUrl}
                          alt="壁纸实时预览"
                          draggable={false}
                          onLoad={(e) =>
                            setImageDims({
                              w: e.currentTarget.naturalWidth,
                              h: e.currentTarget.naturalHeight,
                            })
                          }
                          className={cn(
                            'size-full transition-all duration-200',
                            fit === 'fill' && 'object-cover',
                            fit === 'fit' && 'object-contain',
                            fit === 'stretch' && 'object-fill',
                            fit === 'center' && 'object-none object-center',
                          )}
                        />
                      )}

                      {/* Live Watermark Overlay (Draggable in single mode, tiled grid in tile mode) */}
                      {watermarkActive && wm.layout === 'single' && (
                        <div
                          onPointerDown={handleWatermarkPointerDown}
                          onPointerMove={handleWatermarkPointerMove}
                          onPointerUp={handleWatermarkPointerUp}
                          onPointerCancel={handleWatermarkPointerUp}
                          style={{
                            left: `${wm.xPct}%`,
                            top: `${wm.yPct}%`,
                            opacity: wm.opacity,
                            transform: `translate(-50%, -50%) rotate(${wm.angle}deg)`,
                          }}
                          title="按住鼠标可直接拖拽调整水印位置"
                          className={cn(
                            'absolute z-10 flex cursor-grab flex-col items-center gap-1 rounded-md border border-dashed px-2 py-1 transition-shadow active:cursor-grabbing',
                            wmDragging
                              ? 'border-sky-400 bg-black/25 shadow-lg'
                              : 'border-white/30 hover:border-sky-400/80 hover:bg-black/15',
                          )}
                        >
                          {showWmLogo && (
                            <img
                              src={wm.logoUrl}
                              alt="水印 Logo"
                              draggable={false}
                              style={{ width: `${Math.max(24, wm.logoScalePct * 5.2)}px` }}
                              className="h-auto object-contain"
                            />
                          )}
                          {showWmText && (
                            <div
                              style={{
                                color: wm.color,
                                fontSize: `${Math.max(10, wm.fontSizePct * 3.6)}px`,
                                textShadow: '0 1px 4px rgba(0,0,0,0.55)',
                              }}
                              className="whitespace-pre-wrap text-center font-semibold leading-tight"
                            >
                              {previewWatermarkText}
                            </div>
                          )}
                        </div>
                      )}

                      {watermarkActive && wm.layout === 'tile' && (
                        <div
                          className="pointer-events-none absolute inset-0 z-10 grid grid-cols-3 grid-rows-3 items-center justify-items-center overflow-hidden p-4"
                          style={{ opacity: wm.opacity }}
                        >
                          {Array.from({ length: 9 }).map((_, idx) => (
                            <div
                              key={idx}
                              style={{ transform: `rotate(${wm.angle}deg)` }}
                              className="flex flex-col items-center gap-0.5"
                            >
                              {showWmLogo && (
                                <img
                                  src={wm.logoUrl}
                                  alt=""
                                  draggable={false}
                                  style={{ width: `${Math.max(18, wm.logoScalePct * 3.2)}px` }}
                                  className="h-auto object-contain"
                                />
                              )}
                              {showWmText && (
                                <div
                                  style={{
                                    color: wm.color,
                                    fontSize: `${Math.max(9, wm.fontSizePct * 2.6)}px`,
                                    textShadow: '0 1px 3px rgba(0,0,0,0.45)',
                                  }}
                                  className="whitespace-pre-wrap text-center font-semibold leading-tight"
                                >
                                  {previewWatermarkText}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Simulated Desktop Icons */}
                      <div className="pointer-events-none absolute top-4 left-4 flex flex-col gap-3">
                        {['此电脑', 'AuroraOps'].map((label) => (
                          <div key={label} className="flex flex-col items-center gap-1">
                            <div className="flex size-8 items-center justify-center rounded-lg bg-white/15 text-white backdrop-blur-md">
                              <Icon name={label === '此电脑' ? 'device' : 'shield'} size={15} />
                            </div>
                            <span className="rounded bg-black/40 px-1.5 py-0.5 text-[9px] text-white/95 backdrop-blur-sm">
                              {label}
                            </span>
                          </div>
                        ))}
                      </div>

                      {/* Simulated OS Taskbar */}
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-8 items-center justify-between bg-zinc-950/70 px-3 text-[10px] text-white/85 backdrop-blur-md">
                        <div className="flex items-center gap-2">
                          <span className="size-3.5 rounded-sm bg-sky-400/90" />
                          <span className="h-3.5 w-20 rounded-full bg-white/15" />
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[10px] opacity-85">
                          <span>{FIT_MODES.find((m) => m.value === fit)?.label}</span>
                          {watermarkActive && (
                            <span className="text-sky-300">
                              {wm.layout === 'tile' ? '平铺水印' : `水印 (${wm.xPct}%, ${wm.yPct}%)`}
                            </span>
                          )}
                          <span>15:30</span>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="flex size-full flex-col items-center justify-center gap-2.5 p-6 text-center text-zinc-400">
                      <div className="flex size-12 items-center justify-center rounded-2xl border border-zinc-700/80 bg-zinc-900 text-zinc-300">
                        <Icon name="monitor" size={24} />
                      </div>
                      <div className="space-y-1">
                        <p className="text-sm font-medium text-zinc-200">
                          拖拽壁纸图片到此处，或点击上传
                        </p>
                        <p className="text-xs text-zinc-400">
                          支持 PNG / JPG / WebP / BMP，建议分辨率 1920×1080 或更高
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {/* Minimal Monitor Stand */}
                <div className="mx-auto h-3 w-20 rounded-b-md bg-zinc-800/80" />
                <div className="mx-auto h-1.5 w-36 rounded-full bg-zinc-800/60" />
              </div>

              {/* Watermark Studio Panel */}
              <div className="space-y-3 rounded-xl border border-border-seam bg-surface-recessed p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-foreground">水印设置</span>
                    {watermarkActive && wm.layout === 'single' && (
                      <span className="text-[11px] text-muted-foreground">
                        可在上方屏幕中直接拖拽水印调整位置
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <SegmentedControl<WatermarkMode>
                      ariaLabel="水印类型"
                      value={wm.mode}
                      onChange={(mode) => setWm((prev) => ({ ...prev, mode }))}
                      options={[
                        { value: 'off', label: '关闭' },
                        { value: 'text', label: '文字' },
                        { value: 'logo', label: 'Logo' },
                        { value: 'both', label: '文字+Logo' },
                      ]}
                    />
                    {watermarkActive && (
                      <Button
                        kind="secondary"
                        className="h-7 px-2.5 text-xs"
                        disabled={compositing}
                        onClick={() => void handleDownloadWatermarkedPreview()}
                      >
                        <Icon name="download" size={12} />
                        <span>{compositing ? '合成中…' : '导出预览图'}</span>
                      </Button>
                    )}
                  </div>
                </div>

                {wm.mode !== 'off' && (
                  <div className="space-y-3 border-t border-border-seam pt-3">
                    {/* Layout + Quick Anchors */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <SegmentedControl
                        ariaLabel="水印排布"
                        value={wm.layout}
                        onChange={(layout) =>
                          setWm((prev) => ({
                            ...prev,
                            layout: layout as 'single' | 'tile',
                            angle: layout === 'tile' && prev.angle === 0 ? -24 : layout === 'single' && prev.angle === -24 ? 0 : prev.angle,
                          }))
                        }
                        options={[
                          { value: 'single', label: '单点自由拖拽' },
                          { value: 'tile', label: '全屏斜纹平铺' },
                        ]}
                      />

                      {wm.layout === 'single' && (
                        <div className="flex flex-wrap items-center gap-1">
                          {WATERMARK_ANCHORS.map((a) => (
                            <button
                              key={a.label}
                              type="button"
                              onClick={() => setWm((prev) => ({ ...prev, xPct: a.xPct, yPct: a.yPct }))}
                              className="cursor-pointer rounded-md border border-border-seam bg-card px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
                            >
                              {a.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Text Watermark Controls */}
                    {(wm.mode === 'text' || wm.mode === 'both') && (
                      <div className="space-y-2">
                        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <label className="block text-[11px] text-muted-foreground">
                                水印文字规则（支持动态变量，按每台设备自动替换）
                              </label>
                              {hasDynamicWatermarkVars(wm.text) && (
                                <span className="text-[10px] text-primary">
                                  示例预览：{previewWatermarkText}
                                </span>
                              )}
                            </div>
                            <Input
                              value={wm.text}
                              onChange={(e) => setWm((prev) => ({ ...prev, text: e.target.value }))}
                              placeholder="例如：{deviceName} · 内部专用"
                              className="h-8 text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="block text-[11px] text-muted-foreground">文字颜色</label>
                            <div className="flex h-8 items-center gap-1.5">
                              {WATERMARK_COLORS.map((c) => (
                                <button
                                  key={c}
                                  type="button"
                                  onClick={() => setWm((prev) => ({ ...prev, color: c }))}
                                  style={{ backgroundColor: c }}
                                  className={cn(
                                    'size-5 cursor-pointer rounded-full border transition-transform',
                                    wm.color.toLowerCase() === c
                                      ? 'scale-110 border-primary ring-2 ring-primary/40'
                                      : 'border-border-seam',
                                  )}
                                  aria-label={`选择颜色 ${c}`}
                                />
                              ))}
                              <input
                                type="color"
                                value={wm.color}
                                onChange={(e) => setWm((prev) => ({ ...prev, color: e.target.value }))}
                                className="h-6 w-7 cursor-pointer rounded border border-border-seam bg-transparent p-0"
                                title="自定义颜色"
                              />
                            </div>
                          </div>
                        </div>

                        {/* Clickable dynamic variable insertion chips */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-muted-foreground">点击插入变量：</span>
                          {WATERMARK_VARIABLES.map((v) => (
                            <button
                              key={v.token}
                              type="button"
                              onClick={() =>
                                setWm((prev) => ({
                                  ...prev,
                                  text: prev.text ? `${prev.text}${v.token}` : `${v.token} · 内部专用`,
                                }))
                              }
                              className="cursor-pointer rounded-md border border-border-seam bg-card px-2 py-0.5 text-[11px] text-foreground transition-colors hover:border-primary/50 hover:text-primary"
                            >
                              + {v.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Logo Watermark Controls */}
                    {(wm.mode === 'logo' || wm.mode === 'both') && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-seam bg-card px-3 py-2">
                        <div className="flex items-center gap-2.5">
                          <div className="flex size-9 items-center justify-center overflow-hidden rounded-md border border-border-seam bg-surface-recessed">
                            {wm.logoUrl ? (
                              <img src={wm.logoUrl} alt="Logo" className="max-h-7 max-w-7 object-contain" />
                            ) : (
                              <Icon name="shield" size={16} className="text-muted-foreground" />
                            )}
                          </div>
                          <div>
                            <p className="text-xs font-medium text-foreground">Logo 水印图片</p>
                            <p className="text-[11px] text-muted-foreground">支持透明 PNG / SVG，或直接复用平台品牌 Logo</p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            ref={logoInputRef}
                            type="file"
                            accept=".png,.svg,.webp,.jpg,.jpeg,image/*"
                            className="hidden"
                            onChange={async (e) => {
                              const f = e.target.files?.[0];
                              if (!f) return;
                              const localUrl = URL.createObjectURL(f);
                              setWm((prev) => ({ ...prev, logoUrl: localUrl }));
                              const stored = await uploadToServerWallpaperDir(f, '壁纸/logos');
                              if (stored) {
                                setWm((prev) => ({ ...prev, logoServerFilePath: stored }));
                                appToast.success(`Logo 已归档至「${stored}」`);
                              }
                              e.currentTarget.value = '';
                            }}
                          />
                          <Button
                            kind="secondary"
                            className="h-7 px-2 text-xs"
                            onClick={() => logoInputRef.current?.click()}
                          >
                            上传 Logo
                          </Button>
                          <Button
                            kind="quiet"
                            className="h-7 px-2 text-xs"
                            onClick={() =>
                              setWm((prev) => ({ ...prev, logoUrl: branding.logoUrl }))
                            }
                          >
                            使用品牌 Logo
                          </Button>
                        </div>
                      </div>
                    )}

                    {/* Fine-tune Sliders */}
                    <div className="grid gap-3 sm:grid-cols-3">
                      <label className="space-y-1 text-[11px] text-muted-foreground">
                        <div className="flex justify-between">
                          <span>透明度</span>
                          <span className="font-mono text-foreground">{Math.round(wm.opacity * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={0.1}
                          max={1}
                          step={0.05}
                          value={wm.opacity}
                          onChange={(e) => setWm((prev) => ({ ...prev, opacity: Number(e.target.value) }))}
                          className="w-full accent-primary"
                        />
                      </label>

                      {(wm.mode === 'text' || wm.mode === 'both') ? (
                        <label className="space-y-1 text-[11px] text-muted-foreground">
                          <div className="flex justify-between">
                            <span>字号大小</span>
                            <span className="font-mono text-foreground">{wm.fontSizePct.toFixed(1)}%</span>
                          </div>
                          <input
                            type="range"
                            min={1.5}
                            max={8}
                            step={0.2}
                            value={wm.fontSizePct}
                            onChange={(e) => setWm((prev) => ({ ...prev, fontSizePct: Number(e.target.value) }))}
                            className="w-full accent-primary"
                          />
                        </label>
                      ) : (
                        <label className="space-y-1 text-[11px] text-muted-foreground">
                          <div className="flex justify-between">
                            <span>Logo 尺寸</span>
                            <span className="font-mono text-foreground">{wm.logoScalePct}%</span>
                          </div>
                          <input
                            type="range"
                            min={5}
                            max={30}
                            step={1}
                            value={wm.logoScalePct}
                            onChange={(e) => setWm((prev) => ({ ...prev, logoScalePct: Number(e.target.value) }))}
                            className="w-full accent-primary"
                          />
                        </label>
                      )}

                      <label className="space-y-1 text-[11px] text-muted-foreground">
                        <div className="flex justify-between">
                          <span>旋转角度</span>
                          <span className="font-mono text-foreground">{wm.angle}°</span>
                        </div>
                        <input
                          type="range"
                          min={-45}
                          max={45}
                          step={1}
                          value={wm.angle}
                          onChange={(e) => setWm((prev) => ({ ...prev, angle: Number(e.target.value) }))}
                          className="w-full accent-primary"
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {/* Display Mode Cards */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-foreground">画面适配模式</span>
                  <span className="text-[11px] text-muted-foreground">
                    实时预览不同分辨率终端上的展示效果
                  </span>
                </div>
                <div className="grid gap-2 sm:grid-cols-5">
                  {FIT_MODES.map((m) => {
                    const active = fit === m.value;
                    return (
                      <button
                        key={m.value}
                        type="button"
                        onClick={() => setFit(m.value)}
                        className={cn(
                          'flex cursor-pointer flex-col items-start rounded-xl border p-2.5 text-left transition-colors',
                          active
                            ? 'border-primary bg-primary/10 text-foreground'
                            : 'border-border-seam bg-surface-recessed text-muted-foreground hover:border-foreground/25 hover:text-foreground',
                        )}
                      >
                        <span className="text-xs font-medium text-foreground">{m.label}</span>
                        <span className="mt-1 text-[10px] leading-snug text-muted-foreground">
                          {m.desc}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Tab 2: Auto-Apply & Drift Enforcement Policy Card */}
          <Card className={cn('overflow-hidden', workspaceTab !== 'policy' && 'hidden')}>
            <CardContent className="p-4">
              <div className="space-y-3 rounded-xl border border-border-seam bg-surface-recessed p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-foreground">自动壁纸策略</span>
                      {policyQ.data?.serverFilePath && (policyQ.data.autoOnEnroll || policyQ.data.autoOnOnline) && (
                        <Badge pill tone="positive">
                          已启用 · {policyQ.data.serverFilePath.split('/').pop()}
                        </Badge>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      开启后将使用当前选定壁纸（含水印合成结果）与适配模式自动下发，已应用同版本壁纸的设备自动去重。
                    </p>
                  </div>
                  <Button
                    kind="secondary"
                    className="h-8 px-3 text-xs"
                    disabled={savePolicyMutation.isPending}
                    onClick={() => savePolicyMutation.mutate()}
                  >
                    <Icon name="check" size={13} />
                    <span>{savePolicyMutation.isPending ? '保存中…' : '保存自动策略'}</span>
                  </Button>
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoOnEnroll}
                    onClick={() => setAutoOnEnroll((v) => !v)}
                    className={cn(
                      'flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors',
                      autoOnEnroll
                        ? 'border-primary/50 bg-primary/8'
                        : 'border-border-seam bg-card hover:bg-state-hover',
                    )}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-foreground">注册后自动设置壁纸</p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        新终端完成注册接入后自动下发当前壁纸
                      </p>
                    </div>
                    <span
                      className={cn(
                        'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors',
                        autoOnEnroll ? 'bg-emerald-500' : 'bg-muted-foreground/30',
                      )}
                    >
                      <span
                        className={cn(
                          'inline-block size-3 rounded-full bg-white shadow transition-transform',
                          autoOnEnroll ? 'translate-x-3.5' : 'translate-x-0.5',
                        )}
                      />
                    </span>
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoOnOnline}
                    onClick={() => setAutoOnOnline((v) => !v)}
                    className={cn(
                      'flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors',
                      autoOnOnline
                        ? 'border-primary/50 bg-primary/8'
                        : 'border-border-seam bg-card hover:bg-state-hover',
                    )}
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-foreground">上线后自动设置壁纸</p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        离线终端恢复上线建立通道后自动补发壁纸
                      </p>
                    </div>
                    <span
                      className={cn(
                        'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors',
                        autoOnOnline ? 'bg-emerald-500' : 'bg-muted-foreground/30',
                      )}
                    >
                      <span
                        className={cn(
                          'inline-block size-3 rounded-full bg-white shadow transition-transform',
                          autoOnOnline ? 'translate-x-3.5' : 'translate-x-0.5',
                        )}
                      />
                    </span>
                  </button>
                </div>

                {/* Periodic Check & Enforce Row */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-seam bg-card px-3 py-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enforceEnabled}
                      onClick={() => setEnforceEnabled((v) => !v)}
                      className="flex cursor-pointer items-center gap-2.5 text-left"
                    >
                      <span
                        className={cn(
                          'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors',
                          enforceEnabled ? 'bg-emerald-500' : 'bg-muted-foreground/30',
                        )}
                      >
                        <span
                          className={cn(
                            'inline-block size-3 rounded-full bg-white shadow transition-transform',
                            enforceEnabled ? 'translate-x-3.5' : 'translate-x-0.5',
                          )}
                        />
                      </span>
                      <div>
                        <p className="text-xs font-medium text-foreground">定时检查当前壁纸并自动恢复</p>
                        <p className="text-[11px] text-muted-foreground">
                          {policyQ.data?.lastEnforceSummary
                            ? `上次巡检：${policyQ.data.lastEnforceSummary}`
                            : '按周期读取终端当前壁纸，若被用户手动修改则自动恢复下发'}
                        </p>
                      </div>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="w-32">
                      <SingleSelect<number>
                        id="wp-enforce-interval"
                        label="巡检周期"
                        layout="inline"
                        size="compact"
                        value={enforceIntervalMin}
                        options={[
                          { value: 5, label: '每 5 分钟' },
                          { value: 15, label: '每 15 分钟' },
                          { value: 30, label: '每 30 分钟' },
                          { value: 60, label: '每 1 小时' },
                          { value: 180, label: '每 3 小时' },
                          { value: 360, label: '每 6 小时' },
                        ]}
                        onValueChange={(v) => setEnforceIntervalMin(v)}
                      />
                    </div>
                    <Button
                      kind="quiet"
                      className="h-7 px-2 text-xs"
                      disabled={checkNowMutation.isPending}
                      onClick={() => checkNowMutation.mutate(false)}
                      title="仅读取并检测终端当前壁纸状态"
                    >
                      <Icon name="search" size={12} />
                      <span>读取检查</span>
                    </Button>
                    <Button
                      kind="secondary"
                      className="h-7 px-2 text-xs"
                      disabled={checkNowMutation.isPending}
                      onClick={() => checkNowMutation.mutate(true)}
                      title="检测并自动恢复已被篡改或未下发的终端壁纸"
                    >
                      <Icon name="refresh" size={12} />
                      <span>{checkNowMutation.isPending ? '巡检中…' : '巡检并恢复'}</span>
                    </Button>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Tab 3: Target Device Rollout Selector */}
          <Card className={cn('flex flex-col overflow-hidden', workspaceTab !== 'rollout' && 'hidden')}>
            <CardHeader className="border-b border-border-seam py-3">
              <div className="w-full space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-sm whitespace-nowrap">
                    目标终端{' '}
                    <span className="font-normal text-muted-foreground">
                      (已选 {selectedIds.length} / {devices.length})
                    </span>
                  </CardTitle>
                  <div className="flex shrink-0 flex-wrap items-center gap-2.5 text-xs whitespace-nowrap">
                    {driftedDevices.length > 0 && (
                      <button
                        type="button"
                        className="cursor-pointer font-medium text-amber-500 hover:underline"
                        onClick={() => setSelectedIds(driftedDevices.map((d) => d.id))}
                      >
                        仅选已漂移 ({driftedDevices.length})
                      </button>
                    )}
                    <button
                      type="button"
                      className="cursor-pointer text-primary hover:underline"
                      onClick={() =>
                        setSelectedIds(rolloutDevices.filter((d) => d.online).map((d) => d.id))
                      }
                    >
                      选当前在线
                    </button>
                    <button
                      type="button"
                      className="cursor-pointer text-muted-foreground hover:text-foreground"
                      onClick={() => setSelectedIds([])}
                    >
                      清空
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    value={deviceSearch}
                    onChange={(e) => setDeviceSearch(e.target.value)}
                    placeholder="筛选设备名、主机名或 IP…"
                    className="h-8 min-w-[200px] flex-1 text-xs"
                  />
                  <SegmentedControl
                    ariaLabel="按操作系统筛选"
                    value={osFilter}
                    onChange={(v) => setOsFilter(v as typeof osFilter)}
                    options={[
                      { value: 'all', label: '全部系统' },
                      { value: 'windows', label: 'Windows' },
                      { value: 'linux', label: '信创 / Linux' },
                    ]}
                  />
                  <SegmentedControl
                    ariaLabel="按合规状态筛选"
                    value={driftFilter}
                    onChange={(v) => setDriftFilter(v as typeof driftFilter)}
                    options={[
                      { value: 'all', label: '全部状态' },
                      { value: 'drifted', label: '已漂移' },
                      { value: 'matched', label: '已合规' },
                      { value: 'online', label: '仅在线' },
                    ]}
                  />
                </div>
              </div>
            </CardHeader>

            <CardContent className="flex-1 overflow-y-auto p-3">
              <div className="grid max-h-[540px] grid-cols-1 gap-2 overflow-y-auto pr-0.5 sm:grid-cols-2 lg:grid-cols-3">
                {rolloutDevices.length === 0 ? (
                  <p className="col-span-full py-10 text-center text-xs text-muted-foreground">
                    暂无符合条件的受管终端
                  </p>
                ) : (
                  rolloutDevices.map((d) => {
                    const checked = selectedIds.includes(d.id);
                    const wpStatus = statusByDeviceId.get(d.id);
                    const curFile = wpStatus?.currentPath
                      ? wpStatus.currentPath.split(/[\\/]/).pop()
                      : '';
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => toggleDevice(d.id)}
                        className={cn(
                          'flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors',
                          checked
                            ? 'border-primary bg-primary/10'
                            : 'border-border-seam bg-surface-recessed hover:bg-state-hover',
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <OsIcon os={d.osName} className="size-4.5 shrink-0" />
                          <div className="min-w-0">
                            <p className="truncate text-xs font-medium text-foreground">
                              {d.name || d.hostname || `设备 #${d.id}`}
                            </p>
                            <p className="truncate text-[11px] text-muted-foreground">
                              {d.ip || '—'} · {d.osName || '未知系统'}
                            </p>
                            {wpStatus && (wpStatus.driftStatus || curFile) && (
                              <p
                                className={cn(
                                  'mt-0.5 truncate text-[10px]',
                                  wpStatus.driftStatus === 'drifted'
                                    ? 'text-amber-500'
                                    : wpStatus.driftStatus === 'matched'
                                      ? 'text-emerald-500'
                                      : 'text-muted-foreground',
                                )}
                                title={wpStatus.currentPath || wpStatus.message}
                              >
                                {wpStatus.driftStatus === 'matched'
                                  ? '壁纸已合规'
                                  : wpStatus.driftStatus === 'drifted'
                                    ? '壁纸已被修改'
                                    : wpStatus.driftStatus === 'pending'
                                      ? '待下发'
                                      : '已检测'}
                                {curFile ? ` · ${curFile}` : ''}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <Badge pill tone={d.online ? 'positive' : 'neutral'}>
                            {d.online ? '在线' : '离线'}
                          </Badge>
                          <span
                            className={cn(
                              'flex size-4 items-center justify-center rounded border text-[10px]',
                              checked
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-muted-foreground/40 bg-background',
                            )}
                          >
                            {checked ? '✓' : ''}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Push Receipt Panel */}
        {results.length > 0 && (
          <Card>
            <CardHeader className="border-b border-border-seam py-3">
              <div className="flex w-full flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CardTitle className="text-sm">本次壁纸下发回执</CardTitle>
                  <Badge pill tone={failedIds.length === 0 ? 'positive' : 'warning'}>
                    成功 {succeededCount} / {results.length}
                  </Badge>
                </div>
                {failedIds.length > 0 && (
                  <Button
                    kind="secondary"
                    className="h-7 px-2.5 text-xs"
                    disabled={pushMutation.isPending}
                    onClick={() => pushMutation.mutate(failedIds)}
                  >
                    <Icon name="refresh" size={12} />
                    <span>重试失败设备 ({failedIds.length})</span>
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="grid gap-2.5 p-4 sm:grid-cols-2 lg:grid-cols-3">
              {results.map((r) => (
                <div
                  key={r.deviceId}
                  className="space-y-1 rounded-lg border border-border-seam bg-surface-recessed p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-foreground">
                      #{r.deviceId} {r.deviceName || '未知设备'}
                    </span>
                    <Badge pill tone={r.ok ? 'positive' : 'destructive'}>
                      {r.ok ? '成功' : '失败'}
                    </Badge>
                  </div>
                  <p
                    className={cn(
                      'break-all text-[11px] leading-relaxed',
                      r.ok ? 'text-muted-foreground' : 'text-destructive',
                    )}
                  >
                    {r.message}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </PageContent>

      {pickerOpen && (
        <ServerFilePickerDialog
          token={token}
          title="从服务端文件库选择壁纸"
          initialPath="壁纸"
          onClose={() => setPickerOpen(false)}
          onSelect={(entry) => {
            setServerFilePath(entry.path);
            setFile(null);
            setImageDims(null);
            setPickerOpen(false);
          }}
        />
      )}

      {presetModalOpen && (
        <AdminDialog
          title={activePresetId ? '更新壁纸预设' : '保存为壁纸预设'}
          caption="保存当前壁纸、动态水印规则、画面适配模式与自动下发开关，方便随时一键复用。"
          onClose={() => setPresetModalOpen(false)}
          pending={savePresetMutation.isPending}
        >
          <form
            className="space-y-4 px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              savePresetMutation.mutate();
            }}
          >
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-foreground">预设名称 *</label>
              <Input
                data-dialog-focus
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="例如：办公终端统一壁纸 / 脉点防泄密水印"
                required
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-foreground">备注说明（选填）</label>
              <Input
                value={presetDesc}
                onChange={(e) => setPresetDesc(e.target.value)}
                placeholder="例如：含 {deviceName} 动态水印，适用于全体办公电脑"
              />
            </div>
            <FormActions
              saving={savePresetMutation.isPending}
              cancel={() => setPresetModalOpen(false)}
              text={activePresetId ? '保存更新' : '确认保存预设'}
              disabled={!presetName.trim()}
            />
          </form>
        </AdminDialog>
      )}
    </PageShell>
  );
}
