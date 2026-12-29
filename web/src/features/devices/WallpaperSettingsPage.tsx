import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, createApiClient } from '../../api/client';
import { DeliveryTargets, useDeliveryDevices } from './DeliveryTargets';
import { ConfirmDialog, Drawer, PageContent, PageHeader, PageShell, PreviewDrawer, SearchField, SingleSelect } from '../../components/patterns';
import {
  appToast,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Feedback,
  Icon,
  Input,
  SegmentedControl,
  cn,
} from '../../components/ui';
import { useSession } from '../../state/session';
import { useBranding } from '../settings/branding';
import { ServerFilePickerDialog } from '../serverfiles/ServerFilePickerDialog';
import {
  DEFAULT_WATERMARK_CONFIG,
  WATERMARK_VARIABLES,
  hasDynamicWatermarkVars,
  renderWatermarkedWallpaper,
  resolveWatermarkPreviewText,
  type WallpaperWatermarkConfig,
  type WatermarkMode,
} from './wallpaper-watermark';
import { AdminDialog, FormActions } from '../../components/patterns/FormDialog';

type FitMode = 'fill' | 'fit' | 'stretch' | 'center' | 'tile';

interface WallpaperPushResult {
  deviceId: number;
  deviceName: string;
  ok: boolean;
  message: string;
}

interface WallpaperReceipt {
  jobId: string;
  status: 'running' | 'completed';
  total: number;
  succeeded: number;
  failed: number;
  results: WallpaperPushResult[];
}

type WallpaperCheck = { deviceIds?: number[]; autoRestore: boolean; count: number };
type WallpaperPush = { deviceIds: number[]; count: number } | { retryJobId: string; count: number; deviceIds: number[] };

function imageFromURL(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法读取图片，请选择有效的图片文件'));
    image.src = url;
  });
}

async function rasterLogo(url: string): Promise<File> {
  const img = await imageFromURL(url);
  const canvas = document.createElement('canvas');
  const ratio = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
  canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法转换水印标志');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('无法转换水印标志');
  return new File([blob], `logo-${Date.now()}.png`, { type: 'image/png' });
}

function readWatermark(json?: string): WallpaperWatermarkConfig {
  if (!json) return { ...DEFAULT_WATERMARK_CONFIG };
  try {
    const parsed = JSON.parse(json) as Partial<WallpaperWatermarkConfig>;
    return { ...DEFAULT_WATERMARK_CONFIG, ...parsed,
      logoUrl: parsed.logoUrl && !parsed.logoUrl.startsWith('blob:') ? parsed.logoUrl : '' };
  } catch {
    return { ...DEFAULT_WATERMARK_CONFIG };
  }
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
  const [previewError, setPreviewError] = useState('');
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [previewDeniedFor, setPreviewDeniedFor] = useState('');
  const [loadingLocal, setLoadingLocal] = useState(false);
  const [previewPath, setPreviewPath] = useState('');
  const imageRevision = useRef(0);
  const studioTouched = useRef(false);

  // Auto-apply policy toggles, periodic enforcement & named presets
  const [autoOnEnroll, setAutoOnEnroll] = useState(false);
  const [autoOnOnline, setAutoOnOnline] = useState(false);
  const [enforceEnabled, setEnforceEnabled] = useState(false);
  const [enforceIntervalMin, setEnforceIntervalMin] = useState(30);
  const [policyHydrated, setPolicyHydrated] = useState(false);
  const [useStudioForPolicy, setUseStudioForPolicy] = useState(false);
  const [presetToDelete, setPresetToDelete] = useState<WallpaperPreset | null>(null);
  const [activePresetId, setActivePresetId] = useState<number | null>(null);
  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [presetDesc, setPresetDesc] = useState('');

  const policyQ = useQuery({
    queryKey: ['ops-wallpaper-policy', session?.id],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      createApiClient(window.location.href)<WallpaperPolicy>('/opsDevice/wallpaperPolicy', {
        token,
        signal,
      }),
  });

  const presetsQ = useQuery({
    queryKey: ['ops-wallpaper-presets', session?.id],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      createApiClient(window.location.href)<{ list: WallpaperPreset[] }>(
        '/opsDevice/wallpaperPresets',
        { token, signal },
      ),
  });

  const statusQ = useQuery({
    queryKey: ['ops-wallpaper-status', session?.id],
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
    if (!studioTouched.current) {
      setFit(policyQ.data.fit || 'fill');
      setServerFilePath(policyQ.data.serverFilePath || '');
      setWm(readWatermark(policyQ.data.watermarkJson));
    }
    setPolicyHydrated(true);
  }, [policyQ.data, policyHydrated]);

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
  const [workspaceTab, setWorkspaceTab] = useState<'studio' | 'policy' | 'rollout' | 'receipt'>('studio');
  const [previewDrawerOpen, setPreviewDrawerOpen] = useState(false);
  const [receiptDrawerOpen, setReceiptDrawerOpen] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [pushConfirmation, setPushConfirmation] = useState<WallpaperPush | null>(null);
  const [checkConfirmation, setCheckConfirmation] = useState<WallpaperCheck | null>(null);
  const [checkScope, setCheckScope] = useState<'all' | 'selected'>('all');
  const [resultFilter, setResultFilter] = useState<'all' | 'failed'>('all');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const monitorRef = useRef<HTMLDivElement>(null);

  const { devices, query: devicesQ } = useDeliveryDevices(session, workspaceTab !== 'studio');
  const api = createApiClient(window.location.href);
  const jobStorageKey = session ? `auroraops.wallpaper.latest.${session.id}` : null;
  useEffect(() => {
    setJobId(jobStorageKey ? sessionStorage.getItem(jobStorageKey) : null);
  }, [jobStorageKey]);
  const jobKey = (id: string | null) => ['wallpaper-job', session?.id, id] as const;
  const receiptQ = useQuery({
    queryKey: jobKey(jobId),
    enabled: Boolean(token && jobId),
    queryFn: ({ signal }) => api<WallpaperReceipt>(`/opsDevice/batchWallpaper/${jobId}`, { token, signal }),
    refetchInterval: (query) => query.state.data?.status === 'running' &&
      !(query.state.error instanceof ApiError && [403, 404].includes(query.state.error.code)) ? 2000 : false,
    retry: (count, error) => count < 2 && !(error instanceof ApiError && [403, 404].includes(error.code)),

  });
  const receipt = receiptQ.data;
  const results = receipt?.results ?? [];

  useEffect(() => {
    if (receipt?.status === 'completed') void queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-status'] });
  }, [receipt?.jobId, receipt?.status, queryClient]);

  useEffect(() => () => {
    imageRevision.current++;
  }, []);

  useEffect(() => () => {
    if (previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  useEffect(() => {
    if (!serverFilePath || !token) return;
    const controller = new AbortController();
    let createdUrl = '';
    setPreviewPath('');
    setPreviewDeniedFor('');
    setPreviewError('');
    void (async () => {
      try {
        const response = await fetch(
          `/admin/serverFiles/download?path=${encodeURIComponent(serverFilePath)}`,
          { headers: { Authorization: `Bearer ${token}` }, credentials: 'same-origin', signal: controller.signal },
        );
        if (response.status === 403) {
          if (!controller.signal.aborted) setPreviewDeniedFor(serverFilePath);
          return;
        }
        if (!response.ok) throw new Error('无法加载服务端图片，请检查文件和读取权限');
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        createdUrl = URL.createObjectURL(blob);
        const image = await imageFromURL(createdUrl);
        if (controller.signal.aborted) return;
        setPreviewUrl(createdUrl);
        setPreviewPath(serverFilePath);
        setImageDims({ w: image.naturalWidth, h: image.naturalHeight });
      } catch (error) {
        if (!controller.signal.aborted) setPreviewError(error instanceof Error ? error.message : '加载图片失败');
      }
    })();
    return () => {
      controller.abort();
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [serverFilePath, token, previewAttempt]);

  const [archivedLogoUrl, setArchivedLogoUrl] = useState('');
  useEffect(() => {
    const path = wm.logoServerFilePath;
    setArchivedLogoUrl('');
    if (!path || wm.logoUrl || !token) return;
    const controller = new AbortController();
    let url = '';
    void fetch(`/admin/serverFiles/download?path=${encodeURIComponent(path)}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) throw new Error('无法预览水印标志');
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      await imageFromURL(url);
      if (!controller.signal.aborted) setArchivedLogoUrl(url);
    }).catch(() => {
      if (!controller.signal.aborted) appToast.warning('无法预览水印标志，请确认文件仍可读取');
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [wm.logoServerFilePath, wm.logoUrl, token]);

  useEffect(() => () => {
    if (wm.logoUrl.startsWith('blob:')) URL.revokeObjectURL(wm.logoUrl);
  }, [wm.logoUrl]);

  const uploadToServerWallpaperDir = async (f: File, subDir = '壁纸'): Promise<string> => {
    const form = new FormData();
    form.set('path', subDir);
    form.set('file', f, `${Date.now()}-${crypto.randomUUID?.() ?? Math.random().toString(36).slice(2)}-${f.name}`);
    const data = await api<{ path: string }>('/serverFiles/upload', { method: 'POST', token, body: form });
    if (!data?.path) throw new Error('服务端未返回归档文件路径');
    return data.path;
  };

  const applyLocalFile = async (f: File) => {
    if (!/\.(png|jpe?g|webp|bmp)$/i.test(f.name) || f.size > 32 * 1024 * 1024) {
      setPreviewError('请选择 32 MiB 以内的 PNG、JPG、WebP 或 BMP 图片');
      return;
    }
    studioTouched.current = true;
    const revision = ++imageRevision.current;
    const url = URL.createObjectURL(f);
    setLoadingLocal(true);
    setPreviewError('');
    try {
      const decoded = await imageFromURL(url);
      if (revision !== imageRevision.current) {
        URL.revokeObjectURL(url);
        return;
      }
      setPreviewUrl(url);
      setPreviewPath('');
      setImageDims({ w: decoded.naturalWidth, h: decoded.naturalHeight });
      setServerFilePath('');
      setFile(f);
    } catch (error) {
      URL.revokeObjectURL(url);
      if (revision === imageRevision.current) setPreviewError((error as Error).message);
    } finally {
      if (revision === imageRevision.current) setLoadingLocal(false);
    }
  };

  const clearWallpaper = () => {
    studioTouched.current = true;
    imageRevision.current++;
    setLoadingLocal(false);
    setFile(null);
    setServerFilePath('');
    setPreviewUrl('');
    setPreviewPath('');
    setPreviewError('');
    setImageDims(null);
  };

  const selectServerWallpaper = (path: string) => {
    if (path === serverFilePath && !file && previewPath === path) return;
    clearWallpaper();
    setServerFilePath(path);
    setPreviewAttempt((attempt) => attempt + 1);
  };

  const logoPreview = wm.logoUrl || archivedLogoUrl;
  const hasLogo = (wm.mode === 'logo' || wm.mode === 'both') && Boolean(logoPreview || wm.logoServerFilePath);
  const hasText = (wm.mode === 'text' || wm.mode === 'both') && wm.text.trim().length > 0;
  const previewReady = Boolean(previewUrl && (file || (serverFilePath && previewPath === serverFilePath)));
  const previewDenied = Boolean(serverFilePath && previewDeniedFor === serverFilePath);
  const sourceReady = previewReady || previewDenied;
  const watermarkActive = previewReady && (hasLogo || hasText);

  const handleDownloadWatermarkedPreview = async () => {
    if (!previewUrl || !watermarkActive) return;
    setCompositing(true);
    try {
      const baseName = file?.name || serverFilePath.split('/').pop() || 'wallpaper.png';
      const composited = await renderWatermarkedWallpaper(previewUrl, baseName, { ...wm, logoUrl: logoPreview });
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

  function validateWatermark() {
    if ((wm.mode === 'logo' || wm.mode === 'both') && !hasLogo) throw new Error('请为水印选择标志图片');
    if ((wm.mode === 'text' || wm.mode === 'both') && !hasText) throw new Error('请输入水印文字');
  }

  const prepareStudio = async () => {
    if ((!file && !serverFilePath) || !sourceReady || loadingLocal) throw new Error('请先选择有效的壁纸图片');
    validateWatermark();
    const path = file ? await uploadToServerWallpaperDir(file) : serverFilePath;
    const logoPath = hasLogo
      ? (wm.logoServerFilePath || await uploadToServerWallpaperDir(await rasterLogo(logoPreview), '壁纸/logos'))
      : '';
    return { serverFilePath: path, fit, watermarkJson: JSON.stringify({ ...wm, logoUrl: '', logoServerFilePath: logoPath }) };
  };

  const applyPresetToStudio = (preset: WallpaperPreset) => {
    setActivePresetId(preset.id);
    setPresetName(preset.name);
    setPresetDesc(preset.description || '');
    selectServerWallpaper(preset.serverFilePath);
    setFit(preset.fit || 'fill');
    setWm(readWatermark(preset.watermarkJson));
    setWorkspaceTab('studio');
    appToast.success(`已载入壁纸预设「${preset.name}」`);
  };

  const savePresetMutation = useMutation({
    mutationFn: async () => {
      const original = presetsQ.data?.list.find((preset) => preset.id === activePresetId);
      return api<WallpaperPreset>('/opsDevice/wallpaperPresets/save', {
        method: 'POST', token,
        body: {
          ...await prepareStudio(),
          id: activePresetId ?? 0, name: presetName.trim(), description: presetDesc.trim(),
          autoOnEnroll: original?.autoOnEnroll ?? false, autoOnOnline: original?.autoOnOnline ?? false,
        },
      });
    },
    onSuccess: async (saved) => {
      setActivePresetId(saved.id);
      setPresetModalOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-presets'] });
      appToast.success(`已保存壁纸预设「${saved.name}」`);
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '保存预设失败'),
  });

  const deletePresetMutation = useMutation({
    mutationFn: (id: number) => api(`/opsDevice/wallpaperPresets/${id}/delete`, { method: 'POST', token }),
    onSuccess: async (_, id) => {
      if (activePresetId === id) setActivePresetId(null);
      setPresetToDelete(null);
      await queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-presets'] });
      appToast.success('已删除壁纸预设');
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '删除预设失败'),
  });

  const savePolicyMutation = useMutation({
    mutationFn: async () => {
      if (!policyHydrated) throw new Error('请先加载已保存的壁纸策略');
      const source = useStudioForPolicy ? await prepareStudio() : {
        serverFilePath: policyQ.data?.serverFilePath ?? '',
        fit: policyQ.data?.fit ?? 'fill',
        watermarkJson: policyQ.data?.watermarkJson ?? '',
      };
      if ((autoOnEnroll || autoOnOnline || enforceEnabled) && !source.serverFilePath) {
        throw new Error('请先配置壁纸，并选择「使用当前配置」');
      }
      return api<WallpaperPolicy>('/opsDevice/wallpaperPolicy', {
        method: 'POST', token,
        body: { ...source, autoOnEnroll, autoOnOnline, enforceEnabled, enforceIntervalMin },
      });
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(['ops-wallpaper-policy', session?.id], saved);
      setUseStudioForPolicy(false);
      setEnforceIntervalMin(saved.enforceIntervalMin);
      appToast.success('壁纸策略已保存');
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '保存壁纸设置失败'),
  });

  const checkNowMutation = useMutation({
    mutationFn: (request: WallpaperCheck) =>
      api<{ checked: number; matched: number; restored: number; failed: number }>('/opsDevice/wallpaperCheck', {
        method: 'POST', token, body: { deviceIds: request.deviceIds, autoRestore: request.autoRestore },
      }),
    onSuccess: async (res) => {
      setCheckConfirmation(null);
      appToast[res.failed ? 'warning' : 'success'](`巡检完成：检查 ${res.checked} 台，合规 ${res.matched} 台，恢复 ${res.restored} 台，失败 ${res.failed} 台`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-status'] }),
        queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-policy'] }),
      ]);
    },
  });

  const pushMutation = useMutation({
    mutationFn: async (request: WallpaperPush) => {
      if ('retryJobId' in request) {
        return api<WallpaperReceipt>('/opsDevice/batchWallpaper', {
          method: 'POST', token, body: { retryJobId: request.retryJobId, deviceIds: request.deviceIds },
        });
      }
      if (!sourceReady || loadingLocal) throw new Error('请先选择有效的壁纸图片');
      validateWatermark();
      const form = new FormData();
      form.set('async', 'true');
      form.set('deviceIds', JSON.stringify(request.deviceIds));
      form.set('fit', fit);
      if (hasLogo || hasText) {
        form.set('watermarkJson', JSON.stringify({ ...wm, logoUrl: '' }));
        if (hasLogo && !wm.logoServerFilePath) form.set('logo', await rasterLogo(logoPreview));
      }
      if (file) form.set('file', file);
      else if (serverFilePath) form.set('serverFilePath', serverFilePath);
      return api<WallpaperReceipt>('/opsDevice/batchWallpaper', { method: 'POST', token, body: form });
    },
    onSuccess: (record) => {
      queryClient.setQueryData(jobKey(record.jobId), record);
      setJobId(record.jobId);
      if (jobStorageKey) sessionStorage.setItem(jobStorageKey, record.jobId);
      setPushConfirmation(null);
      setResultFilter('all');
      setWorkspaceTab('receipt');
      setReceiptDrawerOpen(true);
    },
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
      if (osFilter === 'windows' && (!osLower.includes('win') || osLower.includes('darwin'))) return false;
      if (osFilter === 'linux' && !/linux|kylin|uos|ubuntu|debian|centos|麒麟|统信/.test(osLower)) return false;
      if (q) {
        const hay = `${d.name} ${d.hostname} ${d.ip} ${d.osName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [devices, deviceSearch, osFilter]);

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void applyLocalFile(f);
  };

  const onlineIds = new Set(devices.filter((d) => d.online).map((d) => d.id));
  const onlineSelected = selectedIds.filter((id) => onlineIds.has(id));
  const retryIds = results.filter((result) => !result.ok && onlineIds.has(result.deviceId)).map((result) => result.deviceId);
  const retryCount = retryIds.length;
  const showWmLogo = hasLogo && Boolean(logoPreview);
  const showWmText = hasText;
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
      <PageHeader title="壁纸设置" subtitle="配置壁纸和水印，选择在线终端下发，或为终端设置自动应用策略。" />

      <PageContent size="wide" className="space-y-4">
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border-seam bg-card px-4 py-2.5">
          <SegmentedControl<'studio' | 'policy' | 'rollout' | 'receipt'>
            ariaLabel="壁纸工作区切换"
            className="max-w-full overflow-x-auto"
            value={workspaceTab}
            onChange={setWorkspaceTab}
            options={[
              { value: 'studio', label: '配置壁纸' },
              { value: 'rollout', label: '选择终端' },
              { value: 'receipt', label: '下发回执' },
              { value: 'policy', label: '自动策略' },
            ]}
          />
        </div>

        {/* Saved Wallpaper Presets Strip (shown in Policy tab, or quick bar when switching) */}
        {workspaceTab === 'studio' && presets.length > 0 && (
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
                        </div>
                        {p.description && (
                          <p className="text-[10px] text-muted-foreground">{p.description}</p>
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => { deletePresetMutation.reset(); setPresetToDelete(p); }}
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
                    accept=".jpg,.jpeg,.png,.bmp,.webp"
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
                    disabled={loadingLocal}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Icon name="plus" size={13} />
                    <span>{loadingLocal ? '正在读取图片…' : '选择本地图片'}</span>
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
                  {(previewReady || previewDenied) && (
                    <Button kind="quiet" className="h-8 px-2 text-xs" onClick={() => setPreviewDrawerOpen(true)}>
                      <Icon name="eye" size={13} />
                      预览
                    </Button>
                  )}
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-5 p-4 sm:p-5">
              {presetsQ.isError && <Feedback tone="destructive" title="预设加载失败" retry={() => void presetsQ.refetch()} />}
              {previewError && <Feedback title={previewError} tone="destructive" retry={serverFilePath ? () => setPreviewAttempt((value) => value + 1) : undefined} />}
              {previewDenied && <Feedback tone="info" title="当前账号无权预览此文件，下发时由服务端校验图片。" />}
              {serverFilePath && !sourceReady && !previewError && <p className="text-sm text-muted-foreground" role="status">正在加载服务端图片…</p>}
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
                  {previewReady ? (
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
                              src={logoPreview}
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
                                  src={logoPreview}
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
                        aria-pressed={active}
                        onClick={() => { studioTouched.current = true; setFit(m.value); }}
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
              <details className="rounded-xl border border-border-seam p-3">
                <summary className="cursor-pointer text-sm font-medium">水印设置{wm.mode !== 'off' ? ' · 已配置' : ''}</summary>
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
                      onChange={(mode) => { studioTouched.current = true; setWm((prev) => ({ ...prev, mode })); }}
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
                              <img src={logoPreview} alt="Logo" className="max-h-7 max-w-7 object-contain" />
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
                            onChange={(e) => {
                              const file = e.currentTarget.files?.[0];
                              e.currentTarget.value = '';
                              if (!file) return;
                              if (file.size > 4 * 1024 * 1024) {
                                appToast.error('请选择 4 MiB 以内的标志图片');
                                return;
                              }
                              const localUrl = URL.createObjectURL(file);
                              setWm((prev) => ({ ...prev, logoUrl: localUrl, logoServerFilePath: '' }));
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
                              setWm((prev) => ({ ...prev, logoUrl: branding.logoUrl, logoServerFilePath: '' }))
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

              </details>
              <div className="flex flex-wrap justify-end gap-2 border-t border-border-seam pt-4">
                <Button kind="secondary" disabled={!sourceReady || loadingLocal} onClick={() => { if (!activePresetId) { setPresetName(''); setPresetDesc(''); } setPresetModalOpen(true); }}>
                  {activePresetId ? '更新预设' : '存为预设'}
                </Button>
                <Button kind="primary" disabled={!sourceReady || loadingLocal} onClick={() => setWorkspaceTab('rollout')}>选择终端</Button>
              </div>
            </CardContent>
          </Card>

          {workspaceTab === 'policy' && (
          <Card>
            <CardHeader className="border-b border-border-seam">
              <CardTitle className="text-base">自动应用和合规策略</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 p-4">
              {policyQ.isPending && <p role="status" className="text-sm text-muted-foreground">正在加载已保存策略…</p>}
              {policyQ.isError && <Feedback tone="destructive" title="策略加载失败" retry={() => void policyQ.refetch()} />}
              <div className="space-y-3 rounded-xl border border-border-seam bg-surface-recessed p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="break-all text-sm font-medium">
                      已保存壁纸 · {policyQ.data?.serverFilePath?.split('/').pop() || '未设置'}
                    </p>
                    {policyQ.data?.serverFilePath && (
                      <p className="text-xs text-muted-foreground">
                        {FIT_MODES.find((mode) => mode.value === policyQ.data.fit)?.label}
                        {policyQ.data.autoOnEnroll ? ' · 注册自动应用' : ''}
                        {policyQ.data.autoOnOnline ? ' · 上线自动应用' : ''}
                        {policyQ.data.enforceEnabled ? ` · 每 ${policyQ.data.enforceIntervalMin} 分钟检查` : ''}
                      </p>
                    )}
                    {policyQ.data?.lastEnforceSummary && <p className="text-xs text-muted-foreground">{policyQ.data.lastEnforceSummary}</p>}
                  </div>
                  <Button kind="primary" disabled={!policyHydrated || savePolicyMutation.isPending || (useStudioForPolicy && !sourceReady)}
                    onClick={() => savePolicyMutation.mutate()}>
                    {savePolicyMutation.isPending ? '保存中…' : '保存策略'}
                  </Button>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="size-4 accent-primary"
                    disabled={!sourceReady || loadingLocal || savePolicyMutation.isPending} checked={useStudioForPolicy}
                    onChange={(event) => setUseStudioForPolicy(event.target.checked)} />
                  使用当前配置{file || serverFilePath ? ` · ${file?.name ?? serverFilePath.split('/').pop()}` : ''}
                </label>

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
                  </div>
                </div>
              </div>

              <section className="space-y-3 rounded-xl border border-border-seam p-4">
                <h3 className="text-sm font-medium">终端壁纸巡检</h3>
                {statusQ.isError
                  ? <Feedback title="终端合规状态加载失败" tone="destructive" retry={() => void statusQ.refetch()} />
                  : <p className="text-xs text-muted-foreground">已合规 {matchedCount} 台 · 已漂移 {driftedDevices.length} 台</p>}
                <SingleSelect id="wallpaper-check-scope" label="巡检范围" value={checkScope}
                  options={[
                    { value: 'all', label: `全部有权限的在线终端（${onlineCount} 台）` },
                    { value: 'selected', label: `已选在线终端（${onlineSelected.length} 台）` },
                  ]}
                  onValueChange={(value) => setCheckScope(value as typeof checkScope)} />
                <div className="flex flex-wrap items-center gap-2">
                  {[false, true].map((autoRestore) => (
                    <Button key={String(autoRestore)} kind={autoRestore ? 'secondary' : 'quiet'}
                      disabled={devicesQ.isPending || devicesQ.isError || checkNowMutation.isPending ||
                        (checkScope === 'selected' ? !onlineSelected.length : !onlineCount) ||
                        (autoRestore && !policyQ.data?.serverFilePath)}
                      onClick={() => {
                        checkNowMutation.reset();
                        setCheckConfirmation({
                          autoRestore, deviceIds: checkScope === 'selected' ? onlineSelected : undefined,
                          count: checkScope === 'selected' ? onlineSelected.length : onlineCount,
                        });
                      }}>
                      {autoRestore ? '巡检并恢复' : '只读检查'}
                    </Button>
                  ))}
                </div>
              </section>
            </CardContent>
          </Card>
          )}

          {workspaceTab === 'rollout' && (
          <Card>
            <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam">
              <div>
                <CardTitle className="text-base">选择目标终端</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">
                  {file?.name || serverFilePath.split('/').pop() || '请先配置壁纸'} · {FIT_MODES.find((mode) => mode.value === fit)?.label}
                </p>
              </div>
              <Button kind="secondary" onClick={() => setWorkspaceTab('studio')}>返回配置</Button>
            </CardHeader>
            <CardContent className="space-y-4 pt-4">
              <div className="grid gap-2 sm:grid-cols-3">
                <SearchField value={deviceSearch} onChange={setDeviceSearch} onClear={() => setDeviceSearch('')}
                  ariaLabel="筛选目标终端" placeholder="设备名、主机名或 IP" />
                <SingleSelect id="wallpaper-os" label="操作系统" value={osFilter}
                  options={[
                    { value: 'all', label: '全部系统' },
                    { value: 'windows', label: 'Windows' },
                    { value: 'linux', label: '信创 / Linux' },
                  ]}
                  onValueChange={(value) => setOsFilter(value as typeof osFilter)} />
                <SingleSelect id="wallpaper-status" label="终端状态" value={driftFilter}
                  options={[
                    { value: 'all', label: '全部状态' },
                    { value: 'online', label: '仅在线' },
                    { value: 'drifted', label: '已漂移' },
                    { value: 'matched', label: '已合规' },
                  ]}
                  onValueChange={(value) => setDriftFilter(value as typeof driftFilter)} />
              </div>
              <DeliveryTargets devices={devices} filtered={rolloutDevices} selected={selectedIds}
                onChange={setSelectedIds} eligible={(device) => device.online}
                details={(device) => {
                  const status = statusByDeviceId.get(device.id)?.driftStatus;
                  return status === 'drifted' ? <Badge pill tone="warning">已漂移</Badge>
                    : status === 'matched' ? <Badge pill tone="positive">已合规</Badge> : null;
                }}
                loading={devicesQ.isPending} error={devicesQ.isError} reload={() => void devicesQ.refetch()}
              />
              {selectedIds.length !== onlineSelected.length && (
                <Feedback tone="warning" title={`有 ${selectedIds.length - onlineSelected.length} 台已选终端离线或不可用，本次仅下发给在线终端。`} />
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-seam pt-4">
                <span className="text-sm text-muted-foreground">本次目标 · {onlineSelected.length} 台在线</span>
                <Button kind="primary" disabled={!sourceReady || loadingLocal || !onlineSelected.length || devicesQ.isError ||
                    pushMutation.isPending || (receipt?.status === 'running' && !(receiptQ.error instanceof ApiError && [403, 404].includes(receiptQ.error.code)))}
                  onClick={() => {
                    pushMutation.reset();
                    setPushConfirmation({ deviceIds: onlineSelected, count: onlineSelected.length });
                  }}>
                  确认下发（{onlineSelected.length} 台）
                </Button>
              </div>
            </CardContent>
          </Card>
          )}
        </div>

        {workspaceTab === 'receipt' && (
          <Card>
            <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam">
              <CardTitle className="text-base">壁纸下发回执</CardTitle>
              <div className="flex items-center gap-2">
                {receipt && <Button kind="secondary" onClick={() => setReceiptDrawerOpen(true)}>打开任务侧栏</Button>}
                <Button kind="quiet" onClick={() => setWorkspaceTab('rollout')}>返回选择终端</Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4 pt-4">
              {!jobId && <p className="py-6 text-center text-sm text-muted-foreground">提交下发后可在这里查看进度和逐台结果。</p>}
              {jobId && receiptQ.isPending && <p role="status" className="text-sm text-muted-foreground">正在读取回执…</p>}
              {receiptQ.isError && <Feedback tone="destructive" title={receiptQ.error.message} retry={() => void receiptQ.refetch()} />}
              {receipt && (
                <>
                  <div className="flex flex-wrap items-center gap-2" role="status">
                    {receipt.status === 'running' && <Badge pill tone="info">执行中 {receipt.total - receipt.succeeded - receipt.failed}</Badge>}
                    <Badge pill tone="positive">成功 {receipt.succeeded}</Badge>
                    <Badge pill tone={receipt.failed ? 'destructive' : 'neutral'}>失败 {receipt.failed}</Badge>
                    <span className="text-xs text-muted-foreground">共 {receipt.total} 台</span>
                  </div>
                  {receipt.total > 0 && (
                    <progress className="h-2 w-full accent-primary" aria-label="壁纸下发进度"
                      max={receipt.total} value={receipt.succeeded + receipt.failed} />
                  )}
                  {receipt.failed > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <SegmentedControl<'all' | 'failed'> ariaLabel="回执筛选" value={resultFilter}
                        onChange={setResultFilter} options={[{ value: 'all', label: '全部结果' }, { value: 'failed', label: '仅失败' }]} />
                      {receipt.status === 'completed' && (
                        <Button kind="secondary" disabled={!retryCount || pushMutation.isPending}
                          onClick={() => {
                            pushMutation.reset();
                            setPushConfirmation({ retryJobId: receipt.jobId, count: retryCount, deviceIds: retryIds });
                          }}>
                          {retryCount ? `重试在线的失败终端（${retryCount} 台）` : '等待失败终端恢复在线'}
                        </Button>
                      )}
                    </div>
                  )}
                  <div className="divide-y divide-border-seam">
                    {results.filter((result) => resultFilter === 'all' || !result.ok).map((result) => (
                      <div key={result.deviceId} className="flex items-start justify-between gap-3 py-2.5">
                        <div className="min-w-0">
                          <p className="text-sm font-medium">{result.deviceName || `终端 #${result.deviceId}`}</p>
                          <p className="break-words text-xs text-muted-foreground">{result.message}</p>
                        </div>
                        <Badge pill tone={result.ok ? 'positive' : 'destructive'}>{result.ok ? '成功' : '失败'}</Badge>
                      </div>
                    ))}
                  </div>
                </>
              )}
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
            selectServerWallpaper(entry.path);
            setPickerOpen(false);
          }}
        />
      )}

      {pushConfirmation && (
        <ConfirmDialog
          title={'retryJobId' in pushConfirmation ? '重试壁纸下发' : '确认下发壁纸'}
          description={'retryJobId' in pushConfirmation
            ? `使用原批次的壁纸、适配与水印，重试当前在线的 ${pushConfirmation.count} 台失败终端。`
            : `将「${file?.name ?? serverFilePath.split('/').pop()}」下发至 ${pushConfirmation.count} 台在线终端。`}
          confirmText="提交下发" pending={pushMutation.isPending}
          error={pushMutation.error && <Feedback tone="destructive" title={pushMutation.error.message} />}
          onCancel={() => setPushConfirmation(null)} onConfirm={() => pushMutation.mutate(pushConfirmation)}
        />
      )}
      {checkConfirmation && (
        <ConfirmDialog title={checkConfirmation.autoRestore ? '确认巡检并恢复' : '确认只读检查'}
          description={`${checkConfirmation.deviceIds ? '已选在线终端' : '全部有权限的在线终端'} · 当前 ${checkConfirmation.count} 台。`}
          pending={checkNowMutation.isPending}
          error={checkNowMutation.error && <Feedback tone="destructive" title={checkNowMutation.error.message} />}
          onCancel={() => setCheckConfirmation(null)} onConfirm={() => checkNowMutation.mutate(checkConfirmation)}>
          {checkConfirmation.autoRestore && `需要恢复的终端将使用已保存的壁纸「${policyQ.data?.serverFilePath.split('/').pop()}」。`}
        </ConfirmDialog>
      )}
      {presetToDelete && (
        <ConfirmDialog title="删除壁纸预设" description={`删除「${presetToDelete.name}」？`}
          destructive confirmText="删除" pending={deletePresetMutation.isPending}
          onCancel={() => setPresetToDelete(null)} onConfirm={() => deletePresetMutation.mutate(presetToDelete.id)} />
      )}

      {presetModalOpen && (
        <AdminDialog
          title={activePresetId ? '更新壁纸预设' : '保存为壁纸预设'}
          caption="保存当前图片、水印和适配方式，方便再次载入。"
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
      <PreviewDrawer
        open={previewDrawerOpen}
        onOpenChange={setPreviewDrawerOpen}
        title="壁纸预览"
        subtitle="查看当前图片和水印效果"
        mode="wallpaper"
        imageUrl={previewUrl}
        imageAlt="当前壁纸预览"
        deviceName={sampleDevice?.name || sampleDevice?.hostname}
        status={imageDims ? <Badge pill tone="neutral">{imageDims.w} × {imageDims.h}</Badge> : undefined}
      />
      <Drawer
        open={receiptDrawerOpen}
        onOpenChange={setReceiptDrawerOpen}
        title="壁纸下发回执"
        subtitle={jobId ? `任务 ${jobId}` : '逐终端执行结果'}
        widthClassName="max-w-[720px]"
      >
        {receipt ? (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg border border-border-seam bg-surface-recessed p-3"><div className="text-2xs text-muted-foreground">成功</div><div className="mt-1 text-lg font-semibold text-success-foreground">{receipt.succeeded}</div></div>
              <div className="rounded-lg border border-border-seam bg-surface-recessed p-3"><div className="text-2xs text-muted-foreground">失败</div><div className="mt-1 text-lg font-semibold text-destructive-text">{receipt.failed}</div></div>
              <div className="rounded-lg border border-border-seam bg-surface-recessed p-3"><div className="text-2xs text-muted-foreground">总数</div><div className="mt-1 text-lg font-semibold">{receipt.total}</div></div>
            </div>
            <div className="divide-y divide-border-seam rounded-lg border border-border-seam">
              {results.map((result) => (
                <div key={result.deviceId} className="flex items-center justify-between gap-3 px-3 py-3 text-xs">
                  <div className="min-w-0"><div className="truncate font-medium">{result.deviceName || `终端 #${result.deviceId}`}</div><div className="mt-1 truncate text-muted-foreground">{result.message}</div></div>
                  <Badge pill tone={result.ok ? 'positive' : 'destructive'}>{result.ok ? '成功' : '失败'}</Badge>
                </div>
              ))}
            </div>
          </div>
        ) : <p className="text-sm text-muted-foreground">暂无回执</p>}
      </Drawer>
    </PageShell>
  );
}
