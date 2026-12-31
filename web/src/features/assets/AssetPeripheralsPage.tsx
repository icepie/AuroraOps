import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RowSelectionState } from '@tanstack/react-table';
import {
  INVENTORY_CATEGORY_LABELS,
  USB_SUBCATEGORY_LABELS,
  enrollObservedItemToAsset,
  getPeripheralControlSummary,
  listHardwareItems,
  type ObservedItemRow,
  type PeripheralAuditEvent,
  type UnifiedAssetRow,
} from '../../api/inventory';
import { Link } from 'react-router-dom';
import {
  AlertBanner,
  Badge,
  Button,
  Checkbox,
  Icon,
  SegmentedControl,
  Tooltip,
  appToast,
  cn,
} from '../../components/ui';
import {
  DataTable,
  DeviceScopeTreePanel,
  FilterBar,
  PageContent,
  PageHeader,
  PageShell,
  SearchField,
  useDeviceScopeFilter,
  type DataTableColumn,
} from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { Failed, Unavailable } from '../../components/patterns/QueryFeedback';
import { timeLabel } from '../../lib/device-format';
import { SnapshotDiffDialog } from '../../components/patterns/hardware';
import { AssetDetailDrawer } from './AssetDetailDrawer';
import { AssetEditorDialog } from './AssetEditorDialog';
import { AssetStatStrip } from './AssetStatStrip';
import {
  PeripheralAuditEventsPanel,
  PeripheralPolicyPanel,
  PeripheralWhitelistPanel,
} from './PeripheralControlPanels';

type SectionMode = 'peripherals' | 'policy' | 'whitelist' | 'audit' | 'components';

const PERIPHERAL_PILLS = [
  { value: 'peripherals', label: '全部外设' },
  { value: 'usb_storage', label: 'U 盘 / 存储' },
  { value: 'printer', label: '打印机' },
  { value: 'optical_drive', label: '光驱' },
  { value: 'monitor', label: '显示器' },
  { value: 'usb_device', label: '其他 USB 外设' },
];

const COMPONENT_PILLS = [
  { value: 'components', label: '全部部件' },
  { value: 'cpu', label: '处理器' },
  { value: 'gpu', label: '显卡' },
  { value: 'memory', label: '内存' },
  { value: 'disk', label: '物理磁盘' },
  { value: 'nic', label: '网卡' },
  { value: 'motherboard', label: '主板 / BIOS' },
];

function extractVidPid(r: ObservedItemRow): { vid: string; pid: string } {
  if (r.attributesJson) {
    try {
      const attrs = JSON.parse(r.attributesJson) as Record<string, unknown>;
      const vid = typeof attrs.vendorId === 'string' ? attrs.vendorId : '';
      const pid = typeof attrs.productId === 'string' ? attrs.productId : '';
      if (vid || pid) return { vid, pid };
    } catch {
      // fallback to itemKey parsing
    }
  }
  const parts = (r.itemKey || '').split(':');
  if (parts.length >= 2 && /^[0-9a-f]{4}$/i.test(parts[0]) && /^[0-9a-f]{4}$/i.test(parts[1])) {
    return { vid: parts[0].toLowerCase(), pid: parts[1].toLowerCase() };
  }
  return { vid: '', pid: '' };
}

function mapRowToControlCategory(r: ObservedItemRow): string {
  if (r.category === 'usb_storage') return 'usb_storage';
  if (r.category === 'printer') return 'printer';
  if (r.category === 'optical_drive') return 'optical_drive';
  if (r.subCategory === 'mtp_ptp') return 'mtp_ptp';
  if (r.subCategory === 'usb_network') return 'usb_network';
  if (r.subCategory === 'bluetooth' || r.subCategory === 'wireless') return 'bluetooth';
  if (r.subCategory === 'camera' || r.subCategory === 'audio') return 'camera_audio';
  return 'usb_device';
}

export function AssetPeripheralsPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const queryClient = useQueryClient();

  const [section, setSection] = useState<SectionMode>('peripherals');
  const [category, setCategory] = useState('peripherals');
  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [includeVirtual, setIncludeVirtual] = useState(false);
  const [page, setPage] = useState(1);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});

  const [drawerRow, setDrawerRow] = useState<UnifiedAssetRow | null>(null);
  const [editing, setEditing] = useState<Parameters<typeof AssetEditorDialog>[0]['initial'] | null>(null);
  const [diffTarget, setDiffTarget] = useState<{ deviceId: number; deviceName: string } | null>(null);
  const [wlPrefill, setWlPrefill] = useState<{
    category: string;
    label: string;
    vid: string;
    pid: string;
    serialNo: string;
  } | null>(null);

  const allowed = can('/opsAsset/items');
  const canEnrollItem = can('/opsAsset/enrollItem', 'POST');
  const canControlPolicy = can('/opsAsset/peripheralControl/policy', 'POST');
  const scopeFilter = useDeviceScopeFilter({
    enabled: allowed,
    persistKey: 'global-device-scope',
    onFilterChange: () => {
      setPage(1);
      setRowSelection({});
    },
  });
  const {
    effectiveLocationId,
    effectiveDepartmentId,
    treeOpen,
    toggleTree,
    hasScopeCapability: showSidebar,
  } = scopeFilter;

  const activeScope = useMemo<{
    scopeType: 'global' | 'location' | 'department';
    scopeId: number;
    scopeLabel: string;
  }>(() => {
    if (effectiveDepartmentId > 0) {
      return { scopeType: 'department', scopeId: effectiveDepartmentId, scopeLabel: `部门 #${effectiveDepartmentId}` };
    }
    if (effectiveLocationId > 0) {
      return { scopeType: 'location', scopeId: effectiveLocationId, scopeLabel: `位置 #${effectiveLocationId}` };
    }
    return { scopeType: 'global', scopeId: 0, scopeLabel: '全局默认' };
  }, [effectiveDepartmentId, effectiveLocationId]);

  const summaryQ = useQuery({
    queryKey: ['peripheral-control-summary', session?.id],
    enabled: Boolean(session && allowed),
    queryFn: ({ signal }) => getPeripheralControlSummary(session!.token, signal),
  });

  const itemsQ = useQuery({
    queryKey: [
      'hardware-items',
      session?.id,
      category,
      keyword,
      includeVirtual,
      effectiveLocationId,
      effectiveDepartmentId,
      page,
    ],
    enabled: Boolean(session && allowed && (section === 'peripherals' || section === 'components')),
    queryFn: ({ signal }) =>
      listHardwareItems(
        session!.token,
        {
          category,
          keyword,
          includeVirtual,
          locationId: effectiveLocationId,
          departmentId: effectiveDepartmentId,
          page,
          pageSize: 20,
        },
        signal,
      ),
  });

  const invalidateAssetQueries = () => {
    for (const k of [
      'hardware-items',
      'unified-assets',
      'asset-summary',
      'hardware-summary',
      'peripheral-control-summary',
    ]) {
      void queryClient.invalidateQueries({ queryKey: [k] });
    }
  };

  const enrollItemMutation = useMutation({
    mutationFn: ({ row, transfer = false }: { row: ObservedItemRow; transfer?: boolean }) =>
      enrollObservedItemToAsset(session!.token, {
        deviceId: row.deviceId,
        itemKey: row.itemKey,
        assetName: row.displayName,
        transfer,
      }),
    onSuccess: (res) => {
      if (res.transferred) {
        appToast.success(
          `已将外设台账 ${res.assetCode} 从「${res.previousDeviceName || `#${res.previousDeviceId}`}」过户至当前终端`,
        );
      } else if (res.conflict) {
        appToast.warning(
          `该外设已在「${res.existingDeviceName || `#${res.existingDeviceId}`}」入账（${res.assetCode}），请点击「过户到本机」变更归属`,
        );
      } else if (res.created) {
        appToast.success(`已转入资产台账（${res.assetCode}）`);
      } else {
        appToast.message(`已存在关联台账（${res.assetCode}）`);
      }
      invalidateAssetQueries();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '外设入账失败'),
  });

  const enrollBatchMutation = useMutation({
    mutationFn: async (items: ObservedItemRow[]) => {
      let created = 0;
      let skipped = 0;
      let conflicts = 0;
      for (const item of items) {
        const res = await enrollObservedItemToAsset(session!.token, {
          deviceId: item.deviceId,
          itemKey: item.itemKey,
          assetName: item.displayName,
        });
        if (res.conflict) conflicts++;
        else if (res.created) created++;
        else skipped++;
      }
      return { created, skipped, conflicts };
    },
    onSuccess: ({ created, skipped, conflicts }) => {
      setRowSelection({});
      const parts = [`已完成 ${created} 件外设入账`];
      if (skipped > 0) parts.push(`跳过 ${skipped} 件已入账`);
      if (conflicts > 0) parts.push(`${conflicts} 件属于跨机冲突需单独过户`);
      appToast.success(parts.join('，'));
      invalidateAssetQueries();
    },
    onError: (err) => {
      invalidateAssetQueries();
      appToast.error(err instanceof Error ? err.message : '批量入账失败（部分条目可能已成功）');
    },
  });

  const rows = itemsQ.data?.list ?? [];
  const itemRowId = (r: ObservedItemRow) => String(r.id || `${r.deviceId}-${r.category}-${r.itemKey}`);

  function switchSection(next: SectionMode) {
    setSection(next);
    if (next === 'peripherals' || next === 'components') {
      setCategory(next);
    }
    setPage(1);
    setRowSelection({});
  }

  /**
   * Opens the host's AssetDetailDrawer WITHOUT passing the peripheral's own linkedAssetId
   * (passing peripheral assetId as a host record previously risked overwriting peripheral records).
   */
  function inspectHost(r: ObservedItemRow) {
    setDrawerRow({
      rowKey: `dev-${r.deviceId}`,
      recordKind: 'device',
      enrolled: false,
      assetId: 0,
      assetCode: '',
      assetName: r.deviceName || `#${r.deviceId}`,
      assetType: 'host',
      lifecycleStatus: 'in_use',
      isPrimary: true,
      brand: '',
      model: '',
      serialNo: '',
      specification: '',
      custodian: '',
      supplier: '',
      purchasePrice: 0,
      purchaseDate: '',
      warrantyExpireAt: '',
      source: 'discovered',
      remark: '',
      deviceId: r.deviceId,
      deviceName: r.deviceName || `#${r.deviceId}`,
      hostname: r.hostname,
      ip: r.ip,
      osName: '',
      architecture: '',
      departmentId: r.departmentId,
      locationId: r.locationId,
      locationName: '',
      locationPath: r.locationPath,
      cpu: '',
      gpu: '',
      memory: '',
      disk: '',
      peripheralsSummary: '',
      peripheralCount: 0,
      completeness: '',
      unackedChangeCount: 0,
      attachedAssetCount: 0,
      updatedAt: r.updatedAt,
    });
  }

  function openWhitelistFromRow(r: ObservedItemRow) {
    const { vid, pid } = extractVidPid(r);
    setWlPrefill({
      category: mapRowToControlCategory(r),
      label: r.displayName,
      vid,
      pid,
      serialNo: r.serialNo || '',
    });
    setSection('whitelist');
  }

  function openWhitelistFromEvent(ev: PeripheralAuditEvent) {
    setWlPrefill({
      category: ev.category || 'usb_storage',
      label: ev.displayName || `USB ${ev.vid}:${ev.pid}`,
      vid: ev.vid || '',
      pid: ev.pid || '',
      serialNo: ev.serialNo || '',
    });
    setSection('whitelist');
  }

  const columns = useMemo<DataTableColumn<ObservedItemRow>[]>(
    () => [
      {
        id: 'category',
        accessorFn: (r) => r.category,
        header: '类别',
        size: 120,
        meta: {
          label: '类别',
          exportValue: (r) =>
            r.category === 'usb_device' && r.subCategory
              ? USB_SUBCATEGORY_LABELS[r.subCategory] ?? INVENTORY_CATEGORY_LABELS[r.category] ?? r.category
              : INVENTORY_CATEGORY_LABELS[r.category] ?? r.category,
        },
        cell: ({ row }) => {
          const r = row.original;
          const label =
            r.category === 'usb_device' && r.subCategory
              ? USB_SUBCATEGORY_LABELS[r.subCategory] ?? INVENTORY_CATEGORY_LABELS[r.category] ?? r.category
              : INVENTORY_CATEGORY_LABELS[r.category] ?? r.category;
          const tone =
            r.category === 'usb_storage'
              ? 'warning'
              : r.category === 'printer' || r.category === 'optical_drive' || r.category === 'monitor'
                ? 'info'
                : 'neutral';
          return (
            <Badge pill tone={tone}>
              {label}
            </Badge>
          );
        },
      },
      {
        id: 'displayName',
        accessorFn: (r) => r.displayName,
        header: '名称 / 规格',
        size: 230,
        enableHiding: false,
        meta: { label: '名称 / 规格', cellClassName: 'font-medium text-foreground' },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div className="min-w-0">
              <div className="truncate" title={r.displayName}>
                {r.displayName}
                {r.isVirtual && (
                  <Badge pill tone="neutral" className="ml-1.5">
                    虚拟
                  </Badge>
                )}
              </div>
              {r.specSummary && (
                <div className="truncate text-[11px] font-normal text-muted-foreground" title={r.specSummary}>
                  {r.specSummary}
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: 'serialNo',
        accessorFn: (r) => r.serialNo || r.itemKey || '',
        header: '硬件指纹 / 序列号',
        size: 165,
        meta: { label: '硬件指纹 / 序列号', mono: true },
        cell: ({ row }) => {
          const r = row.original;
          const { vid, pid } = extractVidPid(r);
          return (
            <div className="min-w-0">
              <code className="block truncate text-[11px]" title={r.serialNo || r.itemKey}>
                {r.serialNo || r.itemKey || '—'}
              </code>
              {vid && pid && (
                <span className="font-mono text-[10px] text-subtle-foreground">
                  VID:PID {vid}:{pid}
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: 'device',
        accessorFn: (r) => r.deviceName || `#${r.deviceId}`,
        header: '所属终端 / 位置',
        size: 170,
        meta: { label: '所属终端 / 位置' },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div className="min-w-0 text-xs">
              <button
                type="button"
                className="block truncate font-medium text-foreground hover:text-primary hover:underline"
                onClick={() => inspectHost(r)}
              >
                {r.deviceName || `#${r.deviceId}`}
              </button>
              <div className="truncate text-[11px] text-muted-foreground">
                {r.locationPath || r.ip || '—'}
              </div>
            </div>
          );
        },
      },
      {
        id: 'reconcile',
        accessorFn: (r) =>
          r.ownershipMismatch
            ? `跨机接入 原属 ${r.linkedDeviceName || `#${r.linkedDeviceId}`}`
            : r.linkedAssetCode || '未入账',
        header: '台账与管控操作',
        size: 220,
        meta: { label: '台账与管控操作' },
        cell: ({ row }) => {
          const r = row.original;
          const canWhitelist =
            section === 'peripherals' &&
            canControlPolicy &&
            r.category !== 'monitor';
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              {r.ownershipMismatch ? (
                <>
                  <Tooltip
                    label={`台账 ${r.linkedAssetCode} 当前登记在「${r.linkedDeviceName || `#${r.linkedDeviceId}`}」，检测到跨机插拔`}
                  >
                    <Badge pill tone="warning">
                      跨机 · 原属 {r.linkedDeviceName || `#${r.linkedDeviceId}`}
                    </Badge>
                  </Tooltip>
                  {canEnrollItem && (
                    <button
                      type="button"
                      disabled={enrollItemMutation.isPending}
                      onClick={() => enrollItemMutation.mutate({ row: r, transfer: true })}
                      className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-warning/40 bg-surface-warning px-2 text-[11px] font-medium text-warning-text transition-colors hover:opacity-85 disabled:opacity-50"
                    >
                      <span>过户到本机</span>
                    </button>
                  )}
                </>
              ) : r.linkedAssetId ? (
                <Badge pill tone="positive">
                  已入账 {r.linkedAssetCode ? `· ${r.linkedAssetCode}` : ''}
                </Badge>
              ) : section === 'peripherals' && canEnrollItem ? (
                <Tooltip label="一键将该外设登记到资产台账">
                  <button
                    type="button"
                    disabled={enrollItemMutation.isPending}
                    onClick={() => enrollItemMutation.mutate({ row: r })}
                    className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-primary/35 bg-primary/10 px-2 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
                  >
                    <Icon name="plus" size={11} />
                    <span>入账登记</span>
                  </button>
                </Tooltip>
              ) : (
                <span className="text-xs text-muted-foreground">未入账</span>
              )}
              {canWhitelist && (
                <Tooltip label="将该外设的 VID:PID / 序列号加入白名单">
                  <button
                    type="button"
                    onClick={() => openWhitelistFromRow(r)}
                    className="inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-md border border-border bg-card px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-state-hover"
                  >
                    加白名单
                  </button>
                </Tooltip>
              )}
            </div>
          );
        },
      },
      {
        id: 'observedAt',
        accessorFn: (r) => r.observedAt || '',
        header: '最近观测',
        size: 130,
        meta: { label: '最近观测', tabular: true, exportValue: (r) => timeLabel(r.observedAt) },
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
            {timeLabel(row.original.observedAt)}
          </span>
        ),
      },
    ],
    [section, canEnrollItem, canControlPolicy, enrollItemMutation],
  );

  const pills = section === 'peripherals' ? PERIPHERAL_PILLS : COMPONENT_PILLS;
  const summary = summaryQ.data;

  return (
    <PageShell>
      <PageHeader
        title="外设与部件"
        subtitle="集中查看终端外设实时盘点、跨机流转核对、白名单库与插拔审计；各操作系统的外设拦截已收口至终端「平台专属」页逐系统适配。"
        actions={
          allowed && (
            <SegmentedControl<SectionMode>
              ariaLabel="切换外设管控与部件视图"
              value={section}
              onChange={switchSection}
              options={[
                { value: 'peripherals', label: '外设清单' },
                { value: 'whitelist', label: '白名单库' },
                { value: 'audit', label: '插拔审计' },
                { value: 'policy', label: '通用基线' },
                { value: 'components', label: '核心部件' },
              ]}
            />
          )
        }
      />

      <PageContent>
        {!allowed ? (
          <Unavailable />
        ) : (
          <div className="space-y-3">
            {summary && (
              <AssetStatStrip
                items={[
                  {
                    key: 'discovered',
                    label: '已发现外设',
                    value: summary.discoveredPeripherals,
                    hint:
                      summary.mismatchCount > 0
                        ? `跨机归属异常 ${summary.mismatchCount} 件`
                        : '跨机归属全部一致',
                    icon: 'server',
                    tone: summary.mismatchCount > 0 ? 'warning' : 'default',
                    active: section === 'peripherals',
                    onClick: () => switchSection('peripherals'),
                  },
                  {
                    key: 'whitelist',
                    label: '已入白名单',
                    value: summary.whitelistCount,
                    hint:
                      summary.strictPolicyCount > 0
                        ? `${summary.strictPolicyCount} 条管控策略生效中`
                        : '当前默认仅审计',
                    icon: 'check',
                    tone: 'info',
                    active: section === 'whitelist',
                    onClick: () => switchSection('whitelist'),
                  },
                  {
                    key: 'blocked24h',
                    label: '近 24h 拦截 / 只读',
                    value: summary.blocked24hCount,
                    hint: summary.blocked24hCount > 0 ? '点击查看详细审计' : '暂无违规拦截',
                    icon: 'alert',
                    tone: summary.blocked24hCount > 0 ? 'destructive' : 'positive',
                    active: section === 'audit',
                    onClick: () => switchSection('audit'),
                  },
                  {
                    key: 'tempAllow',
                    label: '临时放行中',
                    value: summary.tempAllowActiveCount,
                    hint: summary.tempAllowActiveCount > 0 ? '到期自动收回权限' : '无临时放行终端',
                    icon: 'activity',
                    active: section === 'policy',
                    onClick: () => switchSection('policy'),
                  },
                ]}
              />
            )}

            <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
              {showSidebar && <DeviceScopeTreePanel {...scopeFilter.sidebarProps} />}

              <div className="min-w-0 flex-1 space-y-3">
                {section === 'policy' && session && (
                  <div className="space-y-3">
                    <AlertBanner tone="info" icon={<Icon name="shield" size={14} />}>
                      外设拦截能力已按操作系统拆分为各终端的「平台专属」管控（银河麒麟原生{' '}
                      <code className="font-mono">kysdk-devicesec</code>、Windows{' '}
                      <code className="font-mono">USBSTOR</code>、统信 UOS、Linux）。请优先前往{' '}
                      <Link to="/devices" className="font-medium text-primary underline">
                        设备管理 → 目标终端 → 平台专属
                      </Link>{' '}
                      进行按系统精准拦截；此处保留全局/区域通用策略基线。
                    </AlertBanner>
                    <PeripheralPolicyPanel
                      token={session.token}
                      canManage={canControlPolicy}
                      scopeType={activeScope.scopeType}
                      scopeId={activeScope.scopeId}
                      scopeLabel={activeScope.scopeLabel}
                    />
                  </div>
                )}

                {section === 'whitelist' && session && (
                  <PeripheralWhitelistPanel
                    token={session.token}
                    canManage={canControlPolicy}
                    prefill={wlPrefill}
                    onClearPrefill={() => setWlPrefill(null)}
                  />
                )}

                {section === 'audit' && session && (
                  <PeripheralAuditEventsPanel
                    token={session.token}
                    canManage={canControlPolicy}
                    locationId={effectiveLocationId || undefined}
                    departmentId={effectiveDepartmentId || undefined}
                    onAddWhitelistFromEvent={openWhitelistFromEvent}
                  />
                )}

                {(section === 'peripherals' || section === 'components') && (
                  <>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {pills.map((pill) => (
                        <button
                          key={pill.value}
                          type="button"
                          onClick={() => {
                            setCategory(pill.value);
                            setPage(1);
                            setRowSelection({});
                          }}
                          className={cn(
                            'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                            category === pill.value
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-border-seam bg-card text-muted-foreground hover:border-border hover:text-foreground',
                          )}
                        >
                          {pill.label}
                        </button>
                      ))}
                    </div>

                    <DataTable
                      data={rows}
                      columns={columns}
                      getRowId={itemRowId}
                      ariaLabel="外设与部件清单表格"
                      storageKey={`auroraops-asset-${section}-table-v2`}
                      selectable={section === 'peripherals' && canEnrollItem}
                      rowSelection={rowSelection}
                      onRowSelectionChange={setRowSelection}
                      bulkActions={
                        section === 'peripherals' && canEnrollItem
                          ? (selectedRows) => {
                              const unenrolled = selectedRows.filter((r) => !r.linkedAssetId);
                              if (unenrolled.length === 0) return null;
                              return (
                                <Button
                                  type="button"
                                  kind="primary"
                                  disabled={enrollBatchMutation.isPending}
                                  onClick={() => enrollBatchMutation.mutate(unenrolled)}
                                  className="whitespace-nowrap"
                                >
                                  <Icon name="plus" size={13} />
                                  <span>
                                    {enrollBatchMutation.isPending
                                      ? '批量入账中…'
                                      : `批量入账 (${unenrolled.length})`}
                                  </span>
                                </Button>
                              );
                            }
                          : undefined
                      }
                      enableColumnResizing
                      exportFileName={`auroraops-${section}`}
                      minWidthClassName="min-w-[820px]"
                      loading={itemsQ.isPending}
                      refreshing={itemsQ.isFetching}
                      onRefresh={() => {
                        void itemsQ.refetch();
                        void summaryQ.refetch();
                      }}
                      error={
                        itemsQ.error ? (
                          <Failed error={itemsQ.error} retry={() => void itemsQ.refetch()} />
                        ) : undefined
                      }
                      empty={{
                        title: section === 'peripherals' ? '暂无匹配外设记录' : '暂无匹配硬件部件',
                        description: '插拔外设后客户端约 2.5 秒自动上报；也可切换子分类或在资产台账中触发重新采集。',
                        filtered: Boolean(keyword || effectiveLocationId > 0 || effectiveDepartmentId > 0),
                      }}
                      toolbar={
                        <FilterBar
                          onSubmit={(e: FormEvent) => {
                            e.preventDefault();
                            setPage(1);
                            setRowSelection({});
                            setKeyword(searchInput.trim());
                          }}
                        >
                          {showSidebar && !treeOpen && (
                            <Button
                              type="button"
                              kind={scopeFilter.hasScopeSelection ? 'secondary' : 'quiet'}
                              size="standard"
                              aria-label="展开位置与部门筛选器"
                              aria-expanded={false}
                              onClick={toggleTree}
                              className="gap-1.5"
                            >
                              <Icon name="rows" size={13} />
                              <span>范围筛选</span>
                            </Button>
                          )}
                          <SearchField
                            value={searchInput}
                            onChange={setSearchInput}
                            onClear={() => {
                              setSearchInput('');
                              setKeyword('');
                              setPage(1);
                              setRowSelection({});
                            }}
                            placeholder="搜型号、序列号、VID:PID、端口或所属设备…"
                            ariaLabel="搜索外设或部件"
                          />
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                            <Checkbox
                              checked={includeVirtual}
                              onCheckedChange={(checked) => {
                                setIncludeVirtual(checked);
                                setPage(1);
                                setRowSelection({});
                              }}
                            />
                            <span>包含虚拟打印机 / 虚拟网卡</span>
                          </label>
                          <Button type="submit">查询</Button>
                        </FilterBar>
                      }
                      pagination={
                        itemsQ.data
                          ? {
                              page,
                              pageCount: itemsQ.data.pageCount,
                              totalCount: itemsQ.data.totalCount,
                              onPageChange: (nextPage) => {
                                setPage(nextPage);
                                setRowSelection({});
                              },
                            }
                          : undefined
                      }
                    />
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </PageContent>

      <AssetDetailDrawer
        row={drawerRow}
        initialTab="peripherals"
        onClose={() => setDrawerRow(null)}
        onEdit={(asset) => setEditing(asset)}
        onOpenDiff={(devId, devName) => setDiffTarget({ deviceId: devId, deviceName: devName })}
        onMutated={invalidateAssetQueries}
      />

      {editing && session && (
        <AssetEditorDialog
          initial={editing}
          token={session.token}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            invalidateAssetQueries();
          }}
        />
      )}

      {diffTarget && (
        <SnapshotDiffDialog
          deviceId={diffTarget.deviceId}
          deviceName={diffTarget.deviceName}
          onClose={() => setDiffTarget(null)}
        />
      )}
    </PageShell>
  );
}
