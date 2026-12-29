import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { DeviceRow } from '../../api/contracts';
import { AlertBanner, Badge, Icon, PendingRows, appToast } from '../../components/ui';
import { SingleSelect } from '../../components/patterns';
import { AdminDialog, FormActions } from '../../components/patterns/FormDialog';
import { Failed } from '../../components/patterns/QueryFeedback';
import { getAdminReleases, pushReleaseUpdate, type ClientRelease } from '../releases/data';

function normalizeDevicePlatform(osName?: string): 'windows' | 'linux' | 'macos' {
  const s = (osName ?? '').toLowerCase();
  if (s.includes('win')) return 'windows';
  if (s.includes('mac') || s.includes('darwin')) return 'macos';
  return 'linux';
}

function normalizeDeviceArch(arch?: string): string {
  const s = (arch ?? '').toLowerCase().trim();
  if (s === 'x86_64' || s === 'amd64') return 'amd64';
  if (s === 'aarch64' || s === 'arm64') return 'arm64';
  return s;
}

function isDirectUpdateArtifact(filename: string): boolean {
  const f = filename.toLowerCase();
  return !f.endsWith('.deb') && !f.endsWith('.rpm');
}

export function DeviceUpdateDialog({
  device,
  token,
  cancel,
  done,
}: {
  device: DeviceRow;
  token: string;
  cancel(): void;
  done(): void;
}) {
  const [selectedId, setSelectedId] = useState('');

  const releasesQ = useQuery({
    queryKey: ['admin-releases', 'device-update'],
    queryFn: ({ signal }) => getAdminReleases(token, signal),
    staleTime: 15_000,
  });

  const devPlatform = normalizeDevicePlatform(device.osName);
  const devArch = normalizeDeviceArch(device.architecture);

  const candidates = useMemo(() => {
    const list = (releasesQ.data ?? []).filter((r) => r.published);
    const matching = list.filter(
      (r) => r.platform === devPlatform && (!devArch || r.arch === devArch),
    );
    const pool = matching.length > 0 ? matching : list;
    return [...pool].sort((a, b) => {
      const aRs = a.version.toLowerCase().includes('-rs') || a.filename.toLowerCase().includes('-rs') ? 1 : 0;
      const bRs = b.version.toLowerCase().includes('-rs') || b.filename.toLowerCase().includes('-rs') ? 1 : 0;
      if (aRs !== bRs) return bRs - aRs;
      const aDirect = isDirectUpdateArtifact(a.filename) ? 1 : 0;
      const bDirect = isDirectUpdateArtifact(b.filename) ? 1 : 0;
      if (aDirect !== bDirect) return bDirect - aDirect;
      return (b.publishedAt || '').localeCompare(a.publishedAt || '');
    });
  }, [releasesQ.data, devPlatform, devArch]);

  const effectiveId = selectedId || candidates[0]?.id || '';
  const selectedRelease: ClientRelease | undefined = candidates.find((c) => c.id === effectiveId);

  const mutation = useMutation({
    mutationFn: () => pushReleaseUpdate(token, effectiveId, [device.id]),
    onSuccess: (res) => {
      if (res.pushed > 0) {
        appToast.success(`已向「${device.name}」推送客户端更新 (${selectedRelease?.version ?? ''})`);
        done();
      } else {
        appToast.error('设备当前未在线或推送失败');
      }
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '推送客户端更新失败');
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!effectiveId || mutation.isPending) return;
    mutation.mutate();
  }

  return (
    <AdminDialog
      title={`更新客户端：${device.name || `#${device.id}`}`}
      caption={`当前版本 ${device.clientVersion || '未知'} · ${device.osName || devPlatform} (${device.architecture || devArch || 'unknown'})`}
      onClose={cancel}
      pending={mutation.isPending}
    >
      <form className="admin-editor" onSubmit={submit}>
        {releasesQ.isPending ? (
          <PendingRows label="正在加载已发布客户端版本" />
        ) : releasesQ.isError ? (
          <Failed error={releasesQ.error} />
        ) : candidates.length === 0 ? (
          <AlertBanner tone="warning" icon={<Icon name="alert" size={14} />}>
            暂无已发布的可用客户端版本，请先在「系统设置 → 客户端发布」上传并发布安装包。
          </AlertBanner>
        ) : (
          <>
            {!device.online && (
              <AlertBanner tone="warning" icon={<Icon name="alert" size={14} />}>
                该设备当前处于离线状态，推送更新需要设备在线建立管理通道。
              </AlertBanner>
            )}
            <fieldset className="ao-form-grid" disabled={mutation.isPending}>
              <div className="ao-form-full-row">
                <SingleSelect
                  id="device-update-release"
                  label="选择目标版本"
                  value={effectiveId}
                  options={candidates.map((r) => ({
                    value: r.id,
                    label: `${r.version} · ${r.filename} (${r.platform}/${r.arch})`,
                  }))}
                  onValueChange={(v) => setSelectedId(String(v))}
                />
              </div>
              {selectedRelease && (
                <div className="ao-form-full-row rounded-md border border-border-seam bg-surface-recessed px-3 py-2 text-xs text-muted-foreground">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge pill tone="info">{selectedRelease.version}</Badge>
                    <span>{selectedRelease.filename}</span>
                  </div>
                  {selectedRelease.notes && <p className="mt-1">{selectedRelease.notes}</p>}
                </div>
              )}
            </fieldset>
          </>
        )}

        <FormActions
          saving={mutation.isPending}
          cancel={cancel}
          text="推送更新"
          disabled={!effectiveId || candidates.length === 0 || !device.online}
        />
      </form>
    </AdminDialog>
  );
}
