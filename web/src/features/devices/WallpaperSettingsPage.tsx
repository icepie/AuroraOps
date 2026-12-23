import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { getDevices } from '../../api/operations';
import { OsIcon } from '../../components/bb/os-icon';
import { PageContent, PageHeader, PageShell } from '../../components/patterns';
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
import { ServerFilePickerDialog } from '../serverfiles/ServerFilePickerDialog';
import { overlayDeviceStatuses } from './status-stream';
import { useDeviceStatus } from './use-device-status';

type FitMode = 'fill' | 'fit' | 'stretch' | 'center' | 'tile';

interface WallpaperPushResult {
  deviceId: number;
  deviceName: string;
  ok: boolean;
  message: string;
}

const FIT_MODES: Array<{ value: FitMode; label: string; desc: string }> = [
  { value: 'fill', label: '填充（推荐）', desc: '等比缩放铺满全屏，无黑边' },
  { value: 'fit', label: '适应屏幕', desc: '完整显示画面，边缘留黑' },
  { value: 'stretch', label: '拉伸铺满', desc: '强制拉伸至屏幕宽高' },
  { value: 'center', label: '居中显示', desc: '按原图尺寸居中展示' },
  { value: 'tile', label: '平铺', desc: '重复平铺铺满桌面' },
];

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

  const [file, setFile] = useState<File | null>(null);
  const [serverFilePath, setServerFilePath] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [imageDims, setImageDims] = useState<{ w: number; h: number } | null>(null);
  const [fit, setFit] = useState<FitMode>('fill');
  const [dragging, setDragging] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [deviceSearch, setDeviceSearch] = useState('');
  const [osFilter, setOsFilter] = useState<'all' | 'windows' | 'linux'>('all');
  const [results, setResults] = useState<WallpaperPushResult[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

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

  const [uploadingFile, setUploadingFile] = useState(false);

  const applyLocalFile = async (f: File) => {
    if (!f.type.startsWith('image/')) {
      appToast.error('请选择图片文件（PNG / JPG / WebP / BMP）');
      return;
    }
    setImageDims(null);
    setPreviewUrl(URL.createObjectURL(f));
    setUploadingFile(true);
    try {
      const form = new FormData();
      form.set('path', '壁纸');
      form.set('file', f);
      const res = await fetch('/admin/serverFiles/upload', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        credentials: 'same-origin',
      });
      const json = (await res.json()) as { code: number; message?: string; data?: { path?: string } };
      if (res.ok && json.code === 0) {
        const storedPath = json.data?.path || `壁纸/${f.name}`;
        setServerFilePath(storedPath);
        setFile(null);
        appToast.success(`已归档至服务端文件「${storedPath}」`);
        return;
      }
    } catch {
      // Fallback to direct local upload if server files upload fails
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

  const pushMutation = useMutation({
    mutationFn: async (targetIds: number[]) => {
      const form = new FormData();
      form.set('deviceIds', JSON.stringify(targetIds));
      form.set('fit', fit);
      if (file) {
        form.set('file', file);
      } else if (serverFilePath) {
        form.set('serverFilePath', serverFilePath);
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
    if (f) applyLocalFile(f);
  };

  const failedIds = useMemo(
    () => results.filter((r) => !r.ok).map((r) => r.deviceId),
    [results],
  );
  const succeededCount = useMemo(
    () => results.filter((r) => r.ok).length,
    [results],
  );

  const canPush = selectedIds.length > 0 && Boolean(file || serverFilePath) && !pushMutation.isPending;

  return (
    <PageShell>
      <PageHeader
        title="壁纸设置"
        subtitle="向受管 Windows 与银河麒麟（UKUI / MATE / GNOME / XFCE）终端统一下发桌面壁纸，支持实时屏幕预览与多种适配模式。"
        actions={
          <Button
            kind="primary"
            disabled={!canPush}
            onClick={() => pushMutation.mutate(selectedIds)}
          >
            <Icon name="monitor" size={14} />
            <span>
              {pushMutation.isPending
                ? '正在下发壁纸…'
                : `立即下发壁纸 (${selectedIds.length} 台)`}
            </span>
          </Button>
        }
      />

      <PageContent size="wide" className="space-y-4">
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_380px]">
          {/* Left: Wallpaper Studio & Live Monitor Preview */}
          <Card className="overflow-hidden">
            <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam py-3">
              <div className="flex items-center gap-2">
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

              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/bmp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) applyLocalFile(f);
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
            </CardHeader>

            <CardContent className="space-y-5 p-5">
              {/* Realistic 16:9 Monitor Bezel with Drag & Drop */}
              <div className="mx-auto max-w-2xl">
                <div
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
                    'relative aspect-video w-full overflow-hidden rounded-2xl border-[6px] border-zinc-800 bg-zinc-950 shadow-xl transition-all',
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

          {/* Right: Target Device Selector */}
          <Card className="flex flex-col">
            <CardHeader className="space-y-2.5 border-b border-border-seam py-3">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm">
                  目标终端 <span className="text-muted-foreground font-normal">({selectedIds.length} / {devices.length})</span>
                </CardTitle>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    className="cursor-pointer text-primary hover:underline"
                    onClick={() =>
                      setSelectedIds(filteredDevices.filter((d) => d.online).map((d) => d.id))
                    }
                  >
                    选在线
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

              <div className="space-y-2">
                <Input
                  value={deviceSearch}
                  onChange={(e) => setDeviceSearch(e.target.value)}
                  placeholder="筛选设备名、主机名或 IP…"
                  className="h-8 text-xs"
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
              </div>
            </CardHeader>

            <CardContent className="flex-1 overflow-y-auto p-3">
              <div className="max-h-[460px] space-y-1.5 overflow-y-auto pr-0.5">
                {filteredDevices.length === 0 ? (
                  <p className="py-10 text-center text-xs text-muted-foreground">
                    暂无符合条件的受管终端
                  </p>
                ) : (
                  filteredDevices.map((d) => {
                    const checked = selectedIds.includes(d.id);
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
                                : 'border-border-seam',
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
            <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam py-3">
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
            </CardHeader>
            <CardContent className="grid gap-2 p-4 sm:grid-cols-2 lg:grid-cols-3">
              {results.map((r) => (
                <div
                  key={r.deviceId}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border-seam bg-surface-recessed px-3 py-2 text-xs"
                >
                  <span className="truncate font-medium text-foreground">
                    #{r.deviceId} {r.deviceName || '未知设备'}
                  </span>
                  <Badge pill tone={r.ok ? 'positive' : 'destructive'}>
                    {r.message}
                  </Badge>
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
    </PageShell>
  );
}
