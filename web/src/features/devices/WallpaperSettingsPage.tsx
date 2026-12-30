import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, createApiClient } from '../../api/client';
import type { DeviceRow } from '../../api/contracts';
import { useDeliveryDevices } from './DeliveryTargets';
import {
  DeliverySplitWorkspace,
  DeliveryStickyPane,
  ServerFilePickerDialog,
} from '../../components/patterns/delivery';
import { ConfirmDialog, PageContent, PageHeader, PageShell } from '../../components/patterns';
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
} from '../../components/ui';
import { useSession } from '../../state/session';
import { useBranding } from '../settings/branding';
import {
  DEFAULT_WATERMARK_CONFIG,
  renderWatermarkedWallpaper,
  resolveWatermarkPreviewText,
  type WallpaperWatermarkConfig,
} from './wallpaper-watermark';
import { AdminDialog, FormActions } from '../../components/patterns/FormDialog';
import { formatBytes } from '../../lib/format';
import {
  DEFAULT_PREVIEW_RESOLUTION,
  formatAspectRatio,
  getOrientationLabel,
  imageFromURL,
  rasterLogo,
  readWatermark,
  type FitMode,
  type PreviewResolution,
  type WallpaperCheck,
  type WallpaperDeviceStatus,
  type WallpaperPolicy,
  type WallpaperPreset,
  type WallpaperPush,
  type WallpaperReceipt,
} from './wallpaper/wallpaper-helpers';
import { WallpaperMonitorPreview } from './wallpaper/WallpaperMonitorPreview';
import { WallpaperConfigPanel } from './wallpaper/WallpaperConfigPanel';
import { WallpaperRolloutPanel } from './wallpaper/WallpaperRolloutPanel';
import { WallpaperPolicyPanel } from './wallpaper/WallpaperPolicyPanel';

type RightPanelTab = 'config' | 'rollout' | 'policy';
type MobilePaneTab = 'canvas' | RightPanelTab;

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
  const [targetResolution, setTargetResolution] = useState<PreviewResolution>(DEFAULT_PREVIEW_RESOLUTION);
  const [dragging, setDragging] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [previewDeniedFor, setPreviewDeniedFor] = useState('');
  const [loadingLocal, setLoadingLocal] = useState(false);
  const [previewPath, setPreviewPath] = useState('');
  const imageRevision = useRef(0);
  const studioTouched = useRef(false);

  // Split workbench tab state: wide screens keep canvas left + rightTab docked right;
  // narrow screens (<xl) switch via mobileTab.
  const [rightTab, setRightTab] = useState<RightPanelTab>('config');
  const [mobileTab, setMobileTab] = useState<MobilePaneTab>('canvas');
  const [rolloutMode, setRolloutMode] = useState<'select' | 'receipt'>('select');
  const [inspectedDevice, setInspectedDevice] = useState<DeviceRow | null>(null);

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

  // Watermark Studio state
  const [wm, setWm] = useState<WallpaperWatermarkConfig>(() => ({
    ...DEFAULT_WATERMARK_CONFIG,
  }));
  const [compositing, setCompositing] = useState(false);

  // Rollout & compliance state
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [deviceSearch, setDeviceSearch] = useState('');
  const [osFilter, setOsFilter] = useState<'all' | 'windows' | 'linux'>('all');
  const [driftFilter, setDriftFilter] = useState<'all' | 'drifted' | 'matched' | 'online'>('all');
  const [jobId, setJobId] = useState<string | null>(null);
  const [pushConfirmation, setPushConfirmation] = useState<WallpaperPush | null>(null);
  const [checkConfirmation, setCheckConfirmation] = useState<WallpaperCheck | null>(null);
  const [checkScope, setCheckScope] = useState<'all' | 'selected'>('all');
  const [resultFilter, setResultFilter] = useState<'all' | 'failed'>('all');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const monitorRef = useRef<HTMLDivElement>(null);

  const api = createApiClient(window.location.href);

  const switchRightTab = (next: RightPanelTab) => {
    setRightTab(next);
    setMobileTab(next);
  };

  const handleMobileTabChange = (next: MobilePaneTab) => {
    setMobileTab(next);
    if (next !== 'canvas') setRightTab(next);
  };

  const policyQ = useQuery({
    queryKey: ['ops-wallpaper-policy', session?.id],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      api<WallpaperPolicy>('/opsDevice/wallpaperPolicy', { token, signal }),
  });

  const presetsQ = useQuery({
    queryKey: ['ops-wallpaper-presets', session?.id],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      api<{ list: WallpaperPreset[] }>('/opsDevice/wallpaperPresets', { token, signal }),
  });

  const statusQ = useQuery({
    queryKey: ['ops-wallpaper-status', session?.id],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      api<{ list: WallpaperDeviceStatus[] }>('/opsDevice/wallpaperStatus', { token, signal }),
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

  const { devices, query: devicesQ } = useDeliveryDevices(session, rightTab !== 'config');
  const jobStorageKey = session ? `auroraops.wallpaper.latest.${session.id}` : null;
  useEffect(() => {
    setJobId(jobStorageKey ? sessionStorage.getItem(jobStorageKey) : null);
  }, [jobStorageKey]);

  const jobKey = (id: string | null) => ['wallpaper-job', session?.id, id] as const;
  const receiptQ = useQuery({
    queryKey: jobKey(jobId),
    enabled: Boolean(token && jobId),
    queryFn: ({ signal }) => api<WallpaperReceipt>(`/opsDevice/batchWallpaper/${jobId}`, { token, signal }),
    refetchInterval: (query) =>
      query.state.data?.status === 'running' &&
      !(query.state.error instanceof ApiError && [403, 404].includes(query.state.error.code))
        ? 2000
        : false,
    retry: (count, error) => count < 2 && !(error instanceof ApiError && [403, 404].includes(error.code)),
  });
  const receipt = receiptQ.data;
  const results = receipt?.results ?? [];

  useEffect(() => {
    if (receipt?.status === 'completed') {
      void queryClient.invalidateQueries({ queryKey: ['ops-wallpaper-status'] });
    }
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
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('无法预览水印标志');
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        await imageFromURL(url);
        if (!controller.signal.aborted) setArchivedLogoUrl(url);
      })
      .catch(() => {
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

  const handleWatermarkChange = useCallback((patch: Partial<WallpaperWatermarkConfig>) => {
    studioTouched.current = true;
    setWm((prev) => ({ ...prev, ...patch }));
  }, []);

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
    appToast.success(`已载入壁纸预设「${preset.name}」`);
  };

  const savePresetMutation = useMutation({
    mutationFn: async () => {
      const original = presetsQ.data?.list.find((preset) => preset.id === activePresetId);
      return api<WallpaperPreset>('/opsDevice/wallpaperPresets/save', {
        method: 'POST',
        token,
        body: {
          ...(await prepareStudio()),
          id: activePresetId ?? 0,
          name: presetName.trim(),
          description: presetDesc.trim(),
          autoOnEnroll: original?.autoOnEnroll ?? false,
          autoOnOnline: original?.autoOnOnline ?? false,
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
      const source = useStudioForPolicy
        ? await prepareStudio()
        : {
            serverFilePath: policyQ.data?.serverFilePath ?? '',
            fit: policyQ.data?.fit ?? 'fill',
            watermarkJson: policyQ.data?.watermarkJson ?? '',
          };
      if ((autoOnEnroll || autoOnOnline || enforceEnabled) && !source.serverFilePath) {
        throw new Error('请先配置壁纸，并选择「保存时使用当前画布配置」');
      }
      return api<WallpaperPolicy>('/opsDevice/wallpaperPolicy', {
        method: 'POST',
        token,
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
        method: 'POST',
        token,
        body: { deviceIds: request.deviceIds, autoRestore: request.autoRestore },
      }),
    onSuccess: async (res) => {
      setCheckConfirmation(null);
      appToast[res.failed ? 'warning' : 'success'](
        `巡检完成：检查 ${res.checked} 台，合规 ${res.matched} 台，恢复 ${res.restored} 台，失败 ${res.failed} 台`,
      );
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
          method: 'POST',
          token,
          body: { retryJobId: request.retryJobId, deviceIds: request.deviceIds },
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
      setRolloutMode('receipt');
      switchRightTab('rollout');
    },
  });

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
    if (inspectedDevice) return inspectedDevice;
    if (selectedIds.length > 0) {
      const found = devices.find((d) => d.id === selectedIds[0]);
      if (found) return found;
    }
    return devices.find((d) => d.online) ?? devices[0];
  }, [inspectedDevice, devices, selectedIds]);

  const previewWatermarkText = useMemo(
    () => resolveWatermarkPreviewText(wm.text, sampleDevice),
    [wm.text, sampleDevice],
  );
  const presets = presetsQ.data?.list ?? [];
  const driftedCount = useMemo(
    () => devices.filter((d) => statusByDeviceId.get(d.id)?.driftStatus === 'drifted').length,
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

  const currentSourceName = file?.name ?? (serverFilePath ? serverFilePath.split('/').pop() ?? '' : '');
  const receiptRunning =
    receipt?.status === 'running' &&
    !(receiptQ.error instanceof ApiError && [403, 404].includes(receiptQ.error.code));

  const primaryStage = (
    <Card className="overflow-hidden">
      <CardHeader className="border-b border-border-seam py-3">
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-sm">画布预览</CardTitle>
            {imageDims && (
              <Badge pill tone="neutral">
                {imageDims.w} × {imageDims.h} · {formatAspectRatio(imageDims.w, imageDims.h)}{' '}
                {getOrientationLabel(imageDims.w, imageDims.h)}
              </Badge>
            )}
            {file && (
              <Badge pill tone="info">
                {file.name} · {formatBytes(file.size)}
              </Badge>
            )}
            {!file && serverFilePath && (
              <Badge pill tone="info">
                服务端 · {serverFilePath.split('/').pop()}
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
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
              <span>{loadingLocal ? '读取中…' : '选择本地图片'}</span>
            </Button>
            <Button kind="secondary" className="h-8 text-xs" onClick={() => setPickerOpen(true)}>
              <Icon name="folder" size={13} />
              <span>服务端文件</span>
            </Button>
            {(file || serverFilePath) && (
              <Button kind="quiet" className="h-8 px-2 text-xs text-muted-foreground" onClick={clearWallpaper}>
                清除
              </Button>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4 p-4 sm:p-5">
        {previewError && (
          <Feedback
            title={previewError}
            tone="destructive"
            retry={serverFilePath ? () => setPreviewAttempt((value) => value + 1) : undefined}
          />
        )}
        {previewDenied && (
          <Feedback tone="info" title="当前账号无权预览此文件，下发时由服务端校验图片。" />
        )}
        {serverFilePath && !sourceReady && !previewError && (
          <p className="text-sm text-muted-foreground" role="status">
            正在加载服务端图片…
          </p>
        )}

        <WallpaperMonitorPreview
          monitorRef={monitorRef}
          previewUrl={previewUrl}
          previewReady={previewReady}
          imageDims={imageDims}
          fileSizeBytes={file?.size}
          targetResolution={targetResolution}
          onSelectResolution={setTargetResolution}
          fit={fit}
          onSelectFit={(nextFit) => {
            studioTouched.current = true;
            setFit(nextFit);
          }}
          dragging={dragging}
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
          onPickLocalFile={() => fileInputRef.current?.click()}
          onImageLoaded={setImageDims}
          watermarkActive={watermarkActive}
          wm={wm}
          showWmLogo={showWmLogo}
          showWmText={showWmText}
          logoPreview={logoPreview}
          previewWatermarkText={previewWatermarkText}
          onWatermarkChange={handleWatermarkChange}
        />
      </CardContent>
    </Card>
  );

  const rightFooter =
    rightTab === 'config' ? (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          kind="secondary"
          disabled={!sourceReady || loadingLocal}
          onClick={() => {
            if (!activePresetId) {
              setPresetName('');
              setPresetDesc('');
            }
            setPresetModalOpen(true);
          }}
        >
          {activePresetId ? '更新预设' : '存为预设'}
        </Button>
        <Button
          kind="primary"
          disabled={!sourceReady || loadingLocal}
          onClick={() => {
            setRolloutMode('select');
            switchRightTab('rollout');
          }}
        >
          选择终端
        </Button>
      </div>
    ) : rightTab === 'rollout' ? (
      rolloutMode === 'select' ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            本次目标 · <strong className="text-foreground">{onlineSelected.length}</strong> 台在线
          </span>
          <Button
            kind="primary"
            disabled={
              !sourceReady ||
              loadingLocal ||
              !onlineSelected.length ||
              devicesQ.isError ||
              pushMutation.isPending ||
              receiptRunning
            }
            onClick={() => {
              pushMutation.reset();
              setPushConfirmation({ deviceIds: onlineSelected, count: onlineSelected.length });
            }}
          >
            确认下发（{onlineSelected.length} 台）
          </Button>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {receipt?.status === 'running' ? '正在下发至终端…' : '回执已同步'}
          </span>
          <Button kind="secondary" onClick={() => setRolloutMode('select')}>
            返回选终端
          </Button>
        </div>
      )
    ) : (
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {useStudioForPolicy ? '将同步更新全局壁纸' : '仅更新自动化开关'}
        </span>
        <Button
          kind="primary"
          disabled={!policyHydrated || savePolicyMutation.isPending || (useStudioForPolicy && !sourceReady)}
          onClick={() => savePolicyMutation.mutate()}
        >
          {savePolicyMutation.isPending ? '保存中…' : '保存策略'}
        </Button>
      </div>
    );

  const secondaryPane = (
    <DeliveryStickyPane
      stickyAt="xl"
      header={
        <SegmentedControl<RightPanelTab>
          ariaLabel="壁纸右侧工作面板切换"
          className="w-full"
          value={rightTab}
          onChange={(next) => switchRightTab(next)}
          options={[
            { value: 'config', label: wm.mode !== 'off' ? '配置 · 水印' : '配置' },
            {
              value: 'rollout',
              label:
                receiptRunning
                  ? '下发 · 执行中'
                  : onlineSelected.length > 0
                    ? `下发 (${onlineSelected.length})`
                    : '下发',
            },
            {
              value: 'policy',
              label: driftedCount > 0 ? `策略 · 漂移 ${driftedCount}` : '策略',
            },
          ]}
        />
      }
      footer={rightFooter}
    >
      {rightTab === 'config' && (
        <WallpaperConfigPanel
          presets={presets}
          presetsError={presetsQ.isError}
          onRetryPresets={() => void presetsQ.refetch()}
          activePresetId={activePresetId}
          onResetPreset={() => {
            setActivePresetId(null);
            setPresetName('');
            setPresetDesc('');
          }}
          onApplyPreset={applyPresetToStudio}
          onDeletePreset={(p) => {
            deletePresetMutation.reset();
            setPresetToDelete(p);
          }}
          wm={wm}
          onChangeWatermark={handleWatermarkChange}
          watermarkActive={watermarkActive}
          logoPreview={logoPreview}
          brandLogoUrl={branding.logoUrl}
          logoInputRef={logoInputRef}
          previewWatermarkText={previewWatermarkText}
          compositing={compositing}
          onDownloadWatermarkedPreview={() => void handleDownloadWatermarkedPreview()}
        />
      )}

      {rightTab === 'rollout' && (
        <WallpaperRolloutPanel
          mode={rolloutMode}
          onModeChange={setRolloutMode}
          devices={devices}
          rolloutDevices={rolloutDevices}
          selectedIds={selectedIds}
          onChangeSelectedIds={setSelectedIds}
          onlineSelectedCount={onlineSelected.length}
          deviceSearch={deviceSearch}
          onDeviceSearchChange={setDeviceSearch}
          osFilter={osFilter}
          onOsFilterChange={setOsFilter}
          driftFilter={driftFilter}
          onDriftFilterChange={setDriftFilter}
          statusByDeviceId={statusByDeviceId}
          devicesLoading={devicesQ.isPending}
          devicesError={devicesQ.isError}
          onReloadDevices={() => void devicesQ.refetch()}
          onInspectDevice={(dev) => setInspectedDevice(dev)}
          jobId={jobId}
          receipt={receipt}
          receiptLoading={receiptQ.isPending}
          receiptError={receiptQ.isError ? receiptQ.error : null}
          onRetryReceiptQuery={() => void receiptQ.refetch()}
          resultFilter={resultFilter}
          onResultFilterChange={setResultFilter}
          retryCount={retryCount}
          pushPending={pushMutation.isPending}
          onTriggerRetry={() => {
            if (!receipt) return;
            pushMutation.reset();
            setPushConfirmation({ retryJobId: receipt.jobId, count: retryCount, deviceIds: retryIds });
          }}
        />
      )}

      {rightTab === 'policy' && (
        <WallpaperPolicyPanel
          policy={policyQ.data}
          policyPending={policyQ.isPending}
          policyError={policyQ.isError}
          onRetryPolicy={() => void policyQ.refetch()}
          sourceReady={sourceReady}
          loadingLocal={loadingLocal}
          savingPolicy={savePolicyMutation.isPending}
          currentSourceName={currentSourceName}
          useStudioForPolicy={useStudioForPolicy}
          onUseStudioForPolicyChange={setUseStudioForPolicy}
          autoOnEnroll={autoOnEnroll}
          onToggleAutoOnEnroll={() => setAutoOnEnroll((v) => !v)}
          autoOnOnline={autoOnOnline}
          onToggleAutoOnOnline={() => setAutoOnOnline((v) => !v)}
          enforceEnabled={enforceEnabled}
          onToggleEnforceEnabled={() => setEnforceEnabled((v) => !v)}
          enforceIntervalMin={enforceIntervalMin}
          onEnforceIntervalMinChange={setEnforceIntervalMin}
          statusError={statusQ.isError}
          onRetryStatus={() => void statusQ.refetch()}
          matchedCount={matchedCount}
          driftedCount={driftedCount}
          onlineCount={onlineCount}
          onlineSelectedCount={onlineSelected.length}
          checkScope={checkScope}
          onCheckScopeChange={setCheckScope}
          devicesPending={devicesQ.isPending}
          devicesError={devicesQ.isError}
          checkPending={checkNowMutation.isPending}
          onTriggerCheck={(autoRestore) => {
            checkNowMutation.reset();
            setCheckConfirmation({
              autoRestore,
              deviceIds: checkScope === 'selected' ? onlineSelected : undefined,
              count: checkScope === 'selected' ? onlineSelected.length : onlineCount,
            });
          }}
        />
      )}
    </DeliveryStickyPane>
  );

  return (
    <PageShell>
      <PageHeader
        title="壁纸设置"
        subtitle="左侧实时预览分辨率与水印画布，右侧同步配置、批量下发并管理自动合规策略。"
      />

      <PageContent size="wide" className="space-y-4">
        {/* Compact mobile/narrow switcher (< xl) */}
        <div className="flex items-center justify-between gap-2 rounded-xl border border-border-seam bg-card px-3 py-2 xl:hidden">
          <SegmentedControl<MobilePaneTab>
            ariaLabel="壁纸工作区切换"
            className="w-full overflow-x-auto"
            value={mobileTab}
            onChange={handleMobileTabChange}
            options={[
              { value: 'canvas', label: '画布预览' },
              { value: 'config', label: '配置' },
              { value: 'rollout', label: '下发' },
              { value: 'policy', label: '策略' },
            ]}
          />
        </div>

        <DeliverySplitWorkspace
          ratio="main-inspector"
          primary={primaryStage}
          secondary={secondaryPane}
          hidePrimaryBelowBreakpoint={mobileTab !== 'canvas'}
          hideSecondaryBelowBreakpoint={mobileTab === 'canvas'}
        />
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
          description={
            'retryJobId' in pushConfirmation
              ? `使用原批次的壁纸、适配与水印，重试当前在线的 ${pushConfirmation.count} 台失败终端。`
              : `将「${file?.name ?? serverFilePath.split('/').pop()}」下发至 ${pushConfirmation.count} 台在线终端。`
          }
          confirmText="提交下发"
          pending={pushMutation.isPending}
          error={pushMutation.error && <Feedback tone="destructive" title={pushMutation.error.message} />}
          onCancel={() => setPushConfirmation(null)}
          onConfirm={() => pushMutation.mutate(pushConfirmation)}
        />
      )}

      {checkConfirmation && (
        <ConfirmDialog
          title={checkConfirmation.autoRestore ? '确认巡检并恢复' : '确认只读检查'}
          description={`${checkConfirmation.deviceIds ? '已选在线终端' : '全部有权限的在线终端'} · 当前 ${checkConfirmation.count} 台。`}
          pending={checkNowMutation.isPending}
          error={checkNowMutation.error && <Feedback tone="destructive" title={checkNowMutation.error.message} />}
          onCancel={() => setCheckConfirmation(null)}
          onConfirm={() => checkNowMutation.mutate(checkConfirmation)}
        >
          {checkConfirmation.autoRestore &&
            `需要恢复的终端将使用已保存的壁纸「${policyQ.data?.serverFilePath.split('/').pop()}」。`}
        </ConfirmDialog>
      )}

      {presetToDelete && (
        <ConfirmDialog
          title="删除壁纸预设"
          description={`删除「${presetToDelete.name}」？`}
          destructive
          confirmText="删除"
          pending={deletePresetMutation.isPending}
          onCancel={() => setPresetToDelete(null)}
          onConfirm={() => deletePresetMutation.mutate(presetToDelete.id)}
        />
      )}

      {presetModalOpen && (
        <AdminDialog
          title={activePresetId ? '更新壁纸预设' : '保存为壁纸预设'}
          caption="保存当前图片、水印和适配方式，方便再次载入。"
          onClose={() => setPresetModalOpen(false)}
          pending={savePresetMutation.isPending}
        >
          <form
            className="admin-editor"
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
