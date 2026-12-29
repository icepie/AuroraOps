import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  INVENTORY_CATEGORY_LABELS,
  USB_SUBCATEGORY_LABELS,
  formatCapacityBytes,
  getDeviceInventory,
  triggerInventoryCollect,
  warrantyState,
  type InventoryObservedItem,
} from '../../api/inventory';
import { OsIcon } from '../../components/bb/os-icon';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Checkbox,
  DescriptionGrid,
  DescriptionItem,
  Feedback,
  Icon,
  PendingRows,
  appToast,
} from '../../components/ui';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { AdminDialog } from '../../components/patterns/FormDialog';
import { timeLabel } from '../../lib/device-format';

export interface HardwareDrawerTarget {
  deviceId: number;
  deviceName: string;
  hostname?: string;
  ip?: string;
  osName?: string;
  online?: boolean;
}

function parseAttrs(raw?: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function strVal(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === 'string' ? v.trim() : '';
}

function numVal(obj: Record<string, unknown>, key: string): number {
  const v = obj[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function boolVal(obj: Record<string, unknown>, key: string): boolean {
  return obj[key] === true;
}

function strList(obj: Record<string, unknown>, key: string): string[] {
  const v = obj[key];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
}

export function DeviceHardwareDrawer({
  target,
  onClose,
  onOpenDiff,
  onAddManualAsset,
}: {
  target: HardwareDrawerTarget;
  onClose(): void;
  onOpenDiff?(deviceId: number, deviceName: string): void;
  onAddManualAsset?(deviceId: number): void;
}) {
  const { session } = useSession();
  const { can, canDeviceDetail } = useAccess();
  const queryClient = useQueryClient();
  const [showVirtual, setShowVirtual] = useState(false);

  const canCollect = can('/opsAsset/collect', 'POST');
  const canDiff = can('/opsAsset/snapshots') && can('/opsAsset/snapshotDiff');
  const canEditManual = can('/opsAsset/edit', 'POST');

  const invQ = useQuery({
    queryKey: ['device-observed-inventory', session?.id, String(target.deviceId)],
    enabled: Boolean(session && target.deviceId > 0),
    queryFn: ({ signal }) => getDeviceInventory(session!.token, target.deviceId, signal),
    retry: false,
  });

  const collectMutation = useMutation({
    mutationFn: () => triggerInventoryCollect(session!.token, [target.deviceId]),
    onSuccess: (res) => {
      const first = res.results?.[0];
      if (first?.ok) {
        appToast.success(first.message || '已完成硬件与外设采集');
      } else {
        appToast.error(first?.message || '采集未能完成');
      }
      void invQ.refetch();
      for (const k of ['admin-hardware', 'hardware-summary', 'hardware-items', 'hardware-observed-changes']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '触发采集失败');
    },
  });

  const grouped = useMemo(() => {
    const items = invQ.data?.observedItems ?? [];
    const byCat = new Map<string, InventoryObservedItem[]>();
    for (const it of items) {
      const list = byCat.get(it.category) ?? [];
      list.push(it);
      byCat.set(it.category, list);
    }
    return byCat;
  }, [invQ.data?.observedItems]);

  const latest = invQ.data?.latestSnapshot ?? null;
  const manualAssets = invQ.data?.manualAssets ?? [];
  const osItem = grouped.get('os')?.[0];
  const mbItem = grouped.get('motherboard')?.[0];
  const cpuItem = grouped.get('cpu')?.[0];
  const memPhysItem = grouped.get('memory_physical')?.[0];
  const memOsItem = grouped.get('memory_os')?.[0];
  const disks = grouped.get('disk') ?? [];
  const gpus = grouped.get('gpu') ?? [];
  const allNics = grouped.get('nic') ?? [];
  const nics = showVirtual
    ? allNics
    : allNics.filter((n) => !boolVal(parseAttrs(n.attributesJson), 'isVirtual'));
  const monitors = grouped.get('monitor') ?? [];
  const opticalDrives = grouped.get('optical_drive') ?? [];
  const allPrinters = grouped.get('printer') ?? [];
  const printers = showVirtual
    ? allPrinters
    : allPrinters.filter((p) => !boolVal(parseAttrs(p.attributesJson), 'isVirtual'));
  const usbStorages = grouped.get('usb_storage') ?? [];
  const usbDevices = grouped.get('usb_device') ?? [];

  const memModules = useMemo(() => {
    const attrs = parseAttrs(memPhysItem?.attributesJson);
    return Array.isArray(attrs.modules) ? (attrs.modules as Record<string, unknown>[]) : [];
  }, [memPhysItem?.attributesJson]);

  const mbAttrs = parseAttrs(mbItem?.attributesJson);
  const cpuAttrs = parseAttrs(cpuItem?.attributesJson);
  const osAttrs = parseAttrs(osItem?.attributesJson);

  return (
    <AdminDialog
      title={`硬件与外设档案：${target.deviceName || `#${target.deviceId}`}`}
      caption={[
        `设备 #${target.deviceId}`,
        target.hostname ? `主机名 ${target.hostname}` : '',
        target.ip ? `IP ${target.ip}` : '',
      ]
        .filter(Boolean)
        .join(' · ')}
      wide
      onClose={onClose}
      pending={collectMutation.isPending}
    >
      <div className="space-y-4 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-seam bg-surface-recessed/50 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <OsIcon osName={target.osName} className="size-4 shrink-0" />
            {target.online !== undefined && (
              <Badge dot pill tone={target.online ? 'positive' : 'neutral'}>
                {target.online ? '在线' : '离线'}
              </Badge>
            )}
            {latest && (
              <Badge
                pill
                tone={
                  latest.completeness === 'complete'
                    ? 'positive'
                    : latest.completeness === 'failed'
                      ? 'destructive'
                      : 'warning'
                }
              >
                {latest.completeness === 'complete'
                  ? '完整观测'
                  : latest.completeness === 'failed'
                    ? '采集失败'
                    : '部分观测'}
              </Badge>
            )}
            {latest && (
              <span className="text-muted-foreground">
                最近采集：{timeLabel(latest.collectedAt)}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <Checkbox checked={showVirtual} onCheckedChange={setShowVirtual} />
              <span>显示虚拟设备</span>
            </label>
            {canDiff && onOpenDiff && (
              <Button
                type="button"
                kind="secondary"
                onClick={() => onOpenDiff(target.deviceId, target.deviceName)}
              >
                <Icon name="sort" size={13} />
                <span>快照对比</span>
              </Button>
            )}
            {canCollect && (
              <Button
                type="button"
                kind="primary"
                disabled={collectMutation.isPending}
                onClick={() => collectMutation.mutate()}
              >
                <Icon name="refresh" size={13} />
                <span>{collectMutation.isPending ? '采集中…' : '立即采集'}</span>
              </Button>
            )}
            {canDeviceDetail() && (
              <Link
                to={`/devices/${target.deviceId}`}
                className="inline-flex h-7 items-center rounded-md border border-border px-2.5 text-xs font-medium text-foreground hover:bg-state-hover"
              >
                设备详情
              </Link>
            )}
          </div>
        </div>

        {invQ.isPending ? (
          <PendingRows label="正在加载设备硬件与外设明细" />
        ) : invQ.isError ? (
          <Feedback title="无法加载硬件明细" retry={() => void invQ.refetch()}>
            {invQ.error.message}
          </Feedback>
        ) : !latest && (invQ.data?.observedItems.length ?? 0) === 0 ? (
          <AlertBanner tone="info" icon={<Icon name="info" size={14} />}>
            该设备尚未上报客户端硬件快照。设备在线时可点击右上角「立即采集」主动拉取。
          </AlertBanner>
        ) : (
          <div className="space-y-4 px-5 py-4">
            {/* Core Hardware: System, Motherboard & CPU */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Card className="overflow-hidden">
                <CardHeader className="border-b border-border-seam py-2.5">
                  <CardTitle className="text-xs">系统与主板 / BIOS</CardTitle>
                </CardHeader>
                <DescriptionGrid columns={2}>
                  <DescriptionItem label="操作系统" value={strVal(osAttrs, 'osName') || osItem?.specSummary || '—'} />
                  <DescriptionItem label="内核 / 架构" value={[strVal(osAttrs, 'kernelVersion'), strVal(osAttrs, 'architecture')].filter(Boolean).join(' · ') || '—'} mono />
                  <DescriptionItem label="整机型号" value={[strVal(mbAttrs, 'systemVendor'), strVal(mbAttrs, 'systemModel')].filter(Boolean).join(' ') || strVal(osAttrs, 'hostModel') || '—'} />
                  <DescriptionItem label="主板型号" value={[strVal(mbAttrs, 'boardVendor'), strVal(mbAttrs, 'boardName')].filter(Boolean).join(' ') || '—'} />
                  <DescriptionItem label="主板序列号" value={strVal(mbAttrs, 'boardSerial') || strVal(mbAttrs, 'systemSerial') || '—'} mono />
                  <DescriptionItem label="BIOS 版本" value={[strVal(mbAttrs, 'biosVendor'), strVal(mbAttrs, 'biosVersion'), strVal(mbAttrs, 'biosDate')].filter(Boolean).join(' · ') || '—'} mono />
                </DescriptionGrid>
              </Card>

              <Card className="overflow-hidden">
                <CardHeader className="border-b border-border-seam py-2.5">
                  <CardTitle className="text-xs">处理器与内存汇总</CardTitle>
                </CardHeader>
                <DescriptionGrid columns={2}>
                  <DescriptionItem label="处理器型号" value={strVal(cpuAttrs, 'modelName') || cpuItem?.specSummary || '—'} />
                  <DescriptionItem label="厂商 / 架构" value={[strVal(cpuAttrs, 'vendor'), strVal(cpuAttrs, 'architecture')].filter(Boolean).join(' · ') || '—'} mono />
                  <DescriptionItem
                    label="核心 / 线程"
                    value={
                      numVal(cpuAttrs, 'physicalCores') > 0
                        ? `${numVal(cpuAttrs, 'physicalCores')} 核 / ${numVal(cpuAttrs, 'logicalCores')} 线程`
                        : numVal(cpuAttrs, 'logicalCores') > 0
                          ? `${numVal(cpuAttrs, 'logicalCores')} 线程`
                          : '—'
                    }
                  />
                  <DescriptionItem
                    label="最大主频"
                    value={numVal(cpuAttrs, 'maxFreqMHz') > 0 ? `${(numVal(cpuAttrs, 'maxFreqMHz') / 1000).toFixed(2)} GHz` : '—'}
                    mono
                  />
                  <DescriptionItem label="物理安装内存" value={memPhysItem?.specSummary || '—'} />
                  <DescriptionItem label="OS 可见内存" value={memOsItem?.specSummary || '—'} />
                </DescriptionGrid>
              </Card>
            </div>

            {/* Memory DIMM Modules */}
            {memModules.length > 0 && (
              <Card className="overflow-hidden">
                <CardHeader className="border-b border-border-seam py-2.5">
                  <CardTitle className="text-xs">内存插槽明细（{memModules.length} 根）</CardTitle>
                </CardHeader>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-border-seam bg-surface-recessed/50 text-muted-foreground">
                        <th className="px-3 py-1.5 font-medium">插槽</th>
                        <th className="px-3 py-1.5 font-medium">容量</th>
                        <th className="px-3 py-1.5 font-medium">类型 / 频率</th>
                        <th className="px-3 py-1.5 font-medium">厂商 / 料号</th>
                        <th className="px-3 py-1.5 font-medium">序列号</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-seam">
                      {memModules.map((m, idx) => (
                        <tr key={strVal(m, 'slotKey') || idx}>
                          <td className="px-3 py-1.5 font-mono">{strVal(m, 'slotKey') || `DIMM ${idx + 1}`}</td>
                          <td className="px-3 py-1.5">{formatCapacityBytes(numVal(m, 'capacityBytes'))}</td>
                          <td className="px-3 py-1.5">
                            {[strVal(m, 'memoryType'), numVal(m, 'speedMTs') > 0 ? `${numVal(m, 'speedMTs')} MT/s` : '']
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </td>
                          <td className="px-3 py-1.5">
                            {[strVal(m, 'manufacturer'), strVal(m, 'partNumber')].filter(Boolean).join(' ') || '—'}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-muted-foreground">{strVal(m, 'serialNo') || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            )}

            {/* Physical Disks & GPUs */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Card className="overflow-hidden">
                <CardHeader className="border-b border-border-seam py-2.5">
                  <CardTitle className="text-xs">物理磁盘（{disks.length} 块）</CardTitle>
                </CardHeader>
                {disks.length === 0 ? (
                  <p className="px-3 py-3 text-xs text-muted-foreground">暂未观测到物理磁盘。</p>
                ) : (
                  <ul className="divide-y divide-border-seam text-xs">
                    {disks.map((d) => {
                      const a = parseAttrs(d.attributesJson);
                      return (
                        <li key={d.id || d.itemKey} className="px-3 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-foreground">{strVal(a, 'model') || d.displayName}</span>
                            <Badge pill tone="neutral">{formatCapacityBytes(numVal(a, 'capacityBytes'))}</Badge>
                          </div>
                          <div className="mt-0.5 flex flex-wrap gap-2 font-mono text-[11px] text-muted-foreground">
                            <span>{strVal(a, 'deviceName')}</span>
                            {strVal(a, 'busType') && <span>{strVal(a, 'busType')}</span>}
                            {strVal(a, 'mediaType') && <span>{strVal(a, 'mediaType')}</span>}
                            {(strVal(a, 'serialNo') || strVal(a, 'wwn')) && (
                              <span>SN/WWN: {strVal(a, 'serialNo') || strVal(a, 'wwn')}</span>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>

              <Card className="overflow-hidden">
                <CardHeader className="border-b border-border-seam py-2.5">
                  <CardTitle className="text-xs">显卡 / 显示器（{gpus.length} 显卡 · {monitors.length} 显示器）</CardTitle>
                </CardHeader>
                {gpus.length === 0 && monitors.length === 0 ? (
                  <p className="px-3 py-3 text-xs text-muted-foreground">暂未观测到显卡或外接显示器。</p>
                ) : (
                  <ul className="divide-y divide-border-seam text-xs">
                    {gpus.map((g) => {
                      const a = parseAttrs(g.attributesJson);
                      return (
                        <li key={g.id || g.itemKey} className="px-3 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-foreground">{strVal(a, 'name') || g.displayName}</span>
                            {numVal(a, 'memoryBytes') > 0 && (
                              <Badge pill tone="info">{formatCapacityBytes(numVal(a, 'memoryBytes'))}</Badge>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                            {[strVal(a, 'vendor'), strVal(a, 'busType'), strVal(a, 'driverVersion')].filter(Boolean).join(' · ') || g.source}
                          </div>
                        </li>
                      );
                    })}
                    {monitors.map((m) => {
                      const a = parseAttrs(m.attributesJson);
                      return (
                        <li key={m.id || m.itemKey} className="px-3 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-foreground">{m.displayName}</span>
                            {numVal(a, 'widthPx') > 0 && (
                              <Badge pill tone="neutral">{`${numVal(a, 'widthPx')}×${numVal(a, 'heightPx')}`}</Badge>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                            {m.specSummary || '—'}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
            </div>

            {/* Network Adapters */}
            <Card className="overflow-hidden">
              <CardHeader className="border-b border-border-seam py-2.5">
                <CardTitle className="text-xs">网络适配器（{nics.length} 块）</CardTitle>
              </CardHeader>
              {nics.length === 0 ? (
                <p className="px-3 py-3 text-xs text-muted-foreground">暂未观测到物理网卡。</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-border-seam bg-surface-recessed/50 text-muted-foreground">
                        <th className="px-3 py-1.5 font-medium">接口</th>
                        <th className="px-3 py-1.5 font-medium">MAC 地址</th>
                        <th className="px-3 py-1.5 font-medium">速率 / 状态</th>
                        <th className="px-3 py-1.5 font-medium">IP 地址</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-seam">
                      {nics.map((n) => {
                        const a = parseAttrs(n.attributesJson);
                        const ips = [...strList(a, 'ipv4Addrs'), ...strList(a, 'ipv6Addrs')];
                        const speed = numVal(a, 'speedMbps');
                        return (
                          <tr key={n.id || n.itemKey}>
                            <td className="px-3 py-1.5 font-medium">
                              {strVal(a, 'name') || n.displayName}
                              {boolVal(a, 'isVirtual') && <Badge pill tone="neutral" className="ml-1.5">虚拟</Badge>}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-muted-foreground">{strVal(a, 'macAddress') || '—'}</td>
                            <td className="px-3 py-1.5">
                              <Badge dot pill tone={boolVal(a, 'linkUp') ? 'positive' : 'neutral'}>
                                {speed >= 1000 ? `${(speed / 1000).toFixed(1)} Gbps` : speed > 0 ? `${speed} Mbps` : boolVal(a, 'linkUp') ? '已连接' : '未连接'}
                              </Badge>
                            </td>
                            <td className="px-3 py-1.5 font-mono text-muted-foreground">{ips.join(', ') || '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            {/* Peripherals: USB Storage, Optical Drives, Printers, Other USB Devices */}
            <Card className="overflow-hidden">
              <CardHeader className="border-b border-border-seam py-2.5">
                <CardTitle className="text-xs">
                  外设资产（移动存储 {usbStorages.length} · 光驱 {opticalDrives.length} · 打印机 {printers.length} · 其他 USB {usbDevices.length}）
                </CardTitle>
              </CardHeader>
              {usbStorages.length === 0 &&
              opticalDrives.length === 0 &&
              printers.length === 0 &&
              usbDevices.length === 0 ? (
                <p className="px-3 py-3 text-xs text-muted-foreground">
                  当前未检测到物理外设（U 盘/移动存储、光驱、物理打印机或外接 USB 设备）。
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-border-seam bg-surface-recessed/50 text-muted-foreground">
                        <th className="px-3 py-1.5 font-medium">外设类别</th>
                        <th className="px-3 py-1.5 font-medium">名称</th>
                        <th className="px-3 py-1.5 font-medium">规格 / 端口 / 能力</th>
                        <th className="px-3 py-1.5 font-medium">序列号 / 标识</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-seam">
                      {[...usbStorages, ...opticalDrives, ...printers, ...usbDevices].map((p) => {
                        const a = parseAttrs(p.attributesJson);
                        const sub = strVal(a, 'subCategory');
                        const catLabel =
                          p.category === 'usb_device' && sub
                            ? USB_SUBCATEGORY_LABELS[sub] ?? INVENTORY_CATEGORY_LABELS[p.category]
                            : INVENTORY_CATEGORY_LABELS[p.category] ?? p.category;
                        const sn =
                          strVal(a, 'serialNo') ||
                          (strVal(a, 'vendorId') && strVal(a, 'productId')
                            ? `${strVal(a, 'vendorId')}:${strVal(a, 'productId')}`
                            : '') ||
                          strVal(a, 'portName') ||
                          p.itemKey;
                        return (
                          <tr key={p.id || `${p.category}-${p.itemKey}`}>
                            <td className="px-3 py-1.5 whitespace-nowrap">
                              <Badge
                                pill
                                tone={
                                  p.category === 'usb_storage'
                                    ? 'warning'
                                    : p.category === 'printer'
                                      ? 'info'
                                      : 'neutral'
                                }
                              >
                                {catLabel}
                              </Badge>
                            </td>
                            <td className="px-3 py-1.5 font-medium text-foreground">
                              {p.displayName}
                              {boolVal(a, 'isDefault') && <Badge pill tone="positive" className="ml-1.5">默认</Badge>}
                            </td>
                            <td className="px-3 py-1.5 text-muted-foreground">{p.specSummary || '—'}</td>
                            <td className="px-3 py-1.5 font-mono text-[11px] text-muted-foreground">{sn}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            {/* Independent Manual Asset Ledger for this device */}
            <Card className="overflow-hidden">
              <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-2.5">
                <CardTitle className="text-xs">关联手工资产台账（独立保存 · {manualAssets.length} 条）</CardTitle>
                {canEditManual && onAddManualAsset && (
                  <Button
                    type="button"
                    kind="secondary"
                    onClick={() => onAddManualAsset(target.deviceId)}
                  >
                    <Icon name="plus" size={13} />
                    <span>登记手工资产</span>
                  </Button>
                )}
              </CardHeader>
              {manualAssets.length === 0 ? (
                <p className="px-3 py-3 text-xs text-muted-foreground">
                  暂无绑定到该设备的手工资产台账记录。
                </p>
              ) : (
                <ul className="divide-y divide-border-seam text-xs">
                  {manualAssets.map((a) => {
                    const ws = warrantyState(a.warrantyExpireAt);
                    return (
                      <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <div>
                          <span className="font-medium text-foreground">{a.assetName}</span>
                          {a.assetCode && <code className="ml-2 text-muted-foreground">{a.assetCode}</code>}
                          <div className="text-[11px] text-muted-foreground">
                            {[a.brand, a.model, a.serialNo ? `SN: ${a.serialNo}` : '', a.custodian ? `责任人: ${a.custodian}` : '']
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </div>
                        </div>
                        {a.warrantyExpireAt && (
                          <Badge
                            pill
                            tone={ws === 'expired' ? 'destructive' : ws === 'expiring' ? 'warning' : 'positive'}
                          >
                            维保至 {a.warrantyExpireAt.slice(0, 10)}
                          </Badge>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          </div>
        )}
      </div>
    </AdminDialog>
  );
}
