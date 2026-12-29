import { useId, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  MANUAL_ASSET_TYPES,
  deleteManualAsset,
  listManualAssets,
  saveManualAsset,
  warrantyState,
  type InventoryManualAsset,
} from '../../api/inventory';
import { getDevices, getLocationOptions } from '../../api/operations';
import {
  AlertBanner,
  Badge,
  Button,
  Icon,
  Input,
  Tooltip,
  appToast,
} from '../../components/ui';
import {
  ConfirmDialog,
  DataTable,
  FilterBar,
  FilterDropdown,
  FormField,
  SearchField,
  SingleSelect,
  type DataTableColumn,
} from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { AdminDialog, areDraftsDifferent, FormActions } from '../../components/patterns/FormDialog';
import { Failed } from '../../components/patterns/QueryFeedback';
import { flattenLocationChoices } from '../../api/org-tree';

const ASSET_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  MANUAL_ASSET_TYPES.map((t) => [t.value, t.label]),
);

const WARRANTY_FILTER_OPTIONS = [
  { value: 'all', label: '全部维保' },
  { value: 'valid', label: '在保' },
  { value: 'expiring_30d', label: '30 天内到期' },
  { value: 'expired', label: '已过保' },
];

export function ManualAssetLedgerTab({
  locationId,
  departmentId,
  deviceId,
  externalCreateDeviceId,
  onClearExternalCreate,
}: {
  locationId: number;
  departmentId: number;
  deviceId: number;
  externalCreateDeviceId?: number | null;
  onClearExternalCreate?(): void;
}) {
  const { session } = useSession();
  const { can } = useAccess();
  const queryClient = useQueryClient();

  const canEdit = can('/opsAsset/edit', 'POST');
  const canDelete = can('/opsAsset/delete', 'POST');

  const [assetType, setAssetType] = useState('all');
  const [warrantyStatus, setWarrantyStatus] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);

  const [editing, setEditing] = useState<Partial<InventoryManualAsset> | null>(null);
  const [deleting, setDeleting] = useState<InventoryManualAsset | null>(null);

  const activeEditing =
    editing ??
    (externalCreateDeviceId !== undefined && externalCreateDeviceId !== null
      ? {
          id: 0,
          deviceId: externalCreateDeviceId,
          locationId,
          departmentId,
          assetType: 'peripheral',
          assetName: '',
        }
      : null);

  const listQ = useQuery({
    queryKey: ['manual-assets', session?.id, locationId, departmentId, deviceId, assetType, warrantyStatus, keyword, page],
    enabled: Boolean(session),
    queryFn: ({ signal }) =>
      listManualAssets(
        session!.token,
        { locationId, departmentId, deviceId, assetType, warrantyStatus, keyword, page, pageSize: 20 },
        signal,
      ),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteManualAsset(session!.token, id),
    onSuccess: () => {
      appToast.success('已删除手工资产记录');
      setDeleting(null);
      for (const k of ['manual-assets', 'hardware-summary', 'admin-hardware', 'device-observed-inventory']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '删除资产失败');
    },
  });

  const rows = listQ.data?.list ?? [];

  const columns = useMemo<DataTableColumn<InventoryManualAsset>[]>(
    () => [
      {
        id: 'assetCode',
        accessorFn: (r) => r.assetCode || '',
        header: '资产编号',
        size: 130,
        meta: { label: '资产编号', mono: true },
        cell: ({ row }) => <code>{row.original.assetCode || '—'}</code>,
      },
      {
        id: 'assetName',
        accessorFn: (r) => r.assetName,
        header: '资产名称',
        size: 190,
        enableHiding: false,
        meta: { label: '资产名称', cellClassName: 'font-medium text-foreground' },
      },
      {
        id: 'assetType',
        accessorFn: (r) => r.assetType,
        header: '分类',
        size: 130,
        meta: { label: '分类', exportValue: (r) => ASSET_TYPE_LABELS[r.assetType] ?? (r.assetType || '其他') },
        cell: ({ row }) => (
          <Badge pill tone="neutral">
            {ASSET_TYPE_LABELS[row.original.assetType] ?? (row.original.assetType || '其他')}
          </Badge>
        ),
      },
      {
        id: 'model',
        accessorFn: (r) => [r.brand, r.model].filter(Boolean).join(' '),
        header: '品牌 / 型号',
        size: 170,
        meta: { label: '品牌 / 型号' },
        cell: ({ row }) => [row.original.brand, row.original.model].filter(Boolean).join(' ') || '—',
      },
      {
        id: 'serialNo',
        accessorFn: (r) => r.serialNo || '',
        header: '序列号',
        size: 150,
        meta: { label: '序列号', mono: true },
        cell: ({ row }) => <code className="text-[11px]">{row.original.serialNo || '—'}</code>,
      },
      {
        id: 'custodian',
        accessorFn: (r) => r.custodian || '',
        header: '责任人',
        size: 110,
        meta: { label: '责任人' },
        cell: ({ row }) => row.original.custodian || '—',
      },
      {
        id: 'binding',
        accessorFn: (r) => r.deviceName || r.locationPath || '',
        header: '关联设备 / 位置',
        size: 180,
        meta: { label: '关联设备 / 位置' },
        cell: ({ row }) =>
          [row.original.deviceName, row.original.locationPath].filter(Boolean).join(' · ') || '—',
      },
      {
        id: 'warrantyExpireAt',
        accessorFn: (r) => r.warrantyExpireAt || '',
        header: '维保到期',
        size: 140,
        meta: { label: '维保到期', tabular: true },
        cell: ({ row }) => {
          const exp = row.original.warrantyExpireAt?.slice(0, 10) || '';
          if (!exp) return <span className="text-muted-foreground">—</span>;
          const ws = warrantyState(exp);
          return (
            <Badge
              pill
              tone={ws === 'expired' ? 'destructive' : ws === 'expiring' ? 'warning' : 'positive'}
            >
              {exp}
              {ws === 'expired' ? ' (过保)' : ws === 'expiring' ? ' (临期)' : ''}
            </Badge>
          );
        },
      },
      ...(canEdit || canDelete
        ? [
            {
              id: 'actions',
              header: '操作',
              size: 96,
              enableSorting: false,
              meta: { label: '操作', align: 'right' as const, pin: 'right' as const, excludeFromExport: true },
              cell: ({ row }) => (
                <div className="flex items-center justify-end gap-1">
                  {canEdit && (
                    <Tooltip label="编辑资产">
                      <button
                        type="button"
                        aria-label={`编辑资产 ${row.original.assetName}`}
                        onClick={() => setEditing(row.original)}
                        className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
                      >
                        <Icon name="edit" size={14} />
                      </button>
                    </Tooltip>
                  )}
                  {canDelete && (
                    <Tooltip label="删除资产">
                      <button
                        type="button"
                        aria-label={`删除资产 ${row.original.assetName}`}
                        onClick={() => setDeleting(row.original)}
                        className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive-text"
                      >
                        <Icon name="delete" size={14} />
                      </button>
                    </Tooltip>
                  )}
                </div>
              ),
            } satisfies DataTableColumn<InventoryManualAsset>,
          ]
        : []),
    ],
    [canEdit, canDelete],
  );

  function closeEditor() {
    setEditing(null);
    onClearExternalCreate?.();
  }

  return (
    <div className="space-y-3">
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(r) => String(r.id)}
        ariaLabel="手工资产台账表格"
        storageKey="admin-manual-assets-table"
        enableColumnResizing
        exportFileName="auroraops-manual-assets"
        minWidthClassName="min-w-[860px]"
        loading={listQ.isPending}
        refreshing={listQ.isFetching}
        onRefresh={() => void listQ.refetch()}
        error={listQ.error ? <Failed error={listQ.error} retry={() => void listQ.refetch()} /> : undefined}
        empty={{
          title: '暂无手工资产台账',
          description: '手工台账用于登记资产编号、采购/维保日期、责任人及非自动采集外设，与客户端自动观测严格分离互不覆盖。',
          filtered: Boolean(keyword || assetType !== 'all' || warrantyStatus !== 'all'),
        }}
        toolbar={
          <FilterBar
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setKeyword(searchInput.trim());
            }}
          >
            <SearchField
              value={searchInput}
              onChange={setSearchInput}
              onClear={() => {
                setSearchInput('');
                setKeyword('');
                setPage(1);
              }}
              placeholder="按资产编号、名称、型号、序列号或责任人搜索…"
              ariaLabel="搜索手工资产台账"
            />
            <FilterDropdown
              label="资产类型"
              value={assetType}
              options={[{ value: 'all', label: '全部分类' }, ...MANUAL_ASSET_TYPES]}
              onSelect={(v) => {
                setAssetType(v);
                setPage(1);
              }}
            />
            <FilterDropdown
              label="维保状态"
              value={warrantyStatus}
              options={WARRANTY_FILTER_OPTIONS}
              onSelect={(v) => {
                setWarrantyStatus(v);
                setPage(1);
              }}
            />
            <Button type="submit">查询</Button>
            {canEdit && (
              <Button
                type="button"
                kind="primary"
                onClick={() =>
                  setEditing({
                    id: 0,
                    deviceId,
                    locationId,
                    departmentId,
                    assetType: 'host',
                    assetName: '',
                  })
                }
              >
                <Icon name="plus" size={14} />
                <span>新建手工资产</span>
              </Button>
            )}
          </FilterBar>
        }
        pagination={
          listQ.data
            ? {
                page,
                pageCount: listQ.data.pageCount,
                totalCount: listQ.data.totalCount,
                onPageChange: setPage,
              }
            : undefined
        }
      />

      {activeEditing && session && (
        <ManualAssetEditorDialog
          initial={activeEditing}
          token={session.token}
          onClose={closeEditor}
          onSaved={() => {
            closeEditor();
            for (const k of ['manual-assets', 'hardware-summary', 'admin-hardware', 'device-observed-inventory']) {
              void queryClient.invalidateQueries({ queryKey: [k] });
            }
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        title="确认删除手工资产"
        description={deleting ? `确定删除手工台账记录「${deleting.assetName}」？此操作不会影响客户端自动硬件观测记录。` : ''}
        confirmText="确认删除"
        destructive
        pending={deleteMutation.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) deleteMutation.mutate(deleting.id);
        }}
      />
    </div>
  );
}

function ManualAssetEditorDialog({
  initial,
  token,
  onClose,
  onSaved,
}: {
  initial: Partial<InventoryManualAsset>;
  token: string;
  onClose(): void;
  onSaved(): void;
}) {
  const formId = useId();
  const baseDraft = {
    id: initial.id ?? 0,
    assetCode: initial.assetCode ?? '',
    assetName: initial.assetName ?? '',
    assetType: initial.assetType || 'host',
    brand: initial.brand ?? '',
    model: initial.model ?? '',
    serialNo: initial.serialNo ?? '',
    custodian: initial.custodian ?? '',
    deviceId: initial.deviceId ?? 0,
    locationId: initial.locationId ?? 0,
    departmentId: initial.departmentId ?? 0,
    purchaseDate: initial.purchaseDate?.slice(0, 10) ?? '',
    warrantyExpireAt: initial.warrantyExpireAt?.slice(0, 10) ?? '',
    remark: initial.remark ?? '',
  };
  const [draft, setDraft] = useState(baseDraft);
  const [validation, setValidation] = useState('');

  const devicesQ = useQuery({
    queryKey: ['manual-asset-device-choices'],
    queryFn: ({ signal }) =>
      getDevices(token, { name: '', status: '', groupId: '', page: 1, pageSize: 200 }, signal),
    staleTime: 60_000,
  });
  const locQ = useQuery({
    queryKey: ['ops-location-options-manual'],
    queryFn: ({ signal }) => getLocationOptions(token, signal),
    staleTime: 90_000,
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      saveManualAsset(token, {
        ...draft,
        assetName: draft.assetName.trim(),
      }),
    onSuccess: () => {
      appToast.success(draft.id ? '手工资产台账已更新' : '已登记手工资产台账');
      onSaved();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (saveMutation.isPending) return;
    if (!draft.assetName.trim()) {
      setValidation('资产名称不能为空。');
      return;
    }
    setValidation('');
    saveMutation.mutate();
  }

  const locChoices = flattenLocationChoices(locQ.data?.list);
  const devChoices = devicesQ.data?.list ?? [];

  return (
    <AdminDialog
      title={draft.id ? '编辑手工资产' : '登记手工资产'}
      caption="手工台账用于维护资产编号、采购维保与外设档案，与客户端自动观测快照严格分离。"
      wide
      onClose={onClose}
      pending={saveMutation.isPending}
      dirty={areDraftsDifferent(baseDraft, draft)}
    >
      <form className="admin-editor" onSubmit={submit}>
        {validation && (
          <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
            {validation}
          </AlertBanner>
        )}
        {saveMutation.error && <Failed error={saveMutation.error} />}
        <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2" disabled={saveMutation.isPending}>
          <FormField label="资产名称" htmlFor={`${formId}-name`} required>
            <Input
              id={`${formId}-name`}
              data-dialog-focus
              required
              value={draft.assetName}
              onChange={(e) => setDraft({ ...draft, assetName: e.target.value })}
              placeholder="例如：3F 研发区惠普激光打印机 / 加密狗 UKey"
            />
          </FormField>
          <FormField label="资产编号" htmlFor={`${formId}-code`}>
            <Input
              id={`${formId}-code`}
              value={draft.assetCode}
              onChange={(e) => setDraft({ ...draft, assetCode: e.target.value })}
              placeholder="例如：IT-2026-0088"
            />
          </FormField>
          <SingleSelect
            id={`${formId}-type`}
            label="资产分类"
            value={draft.assetType}
            options={MANUAL_ASSET_TYPES.map((t) => ({ value: t.value, label: t.label }))}
            onValueChange={(v) => setDraft({ ...draft, assetType: v })}
          />
          <FormField label="责任人 / 使用人" htmlFor={`${formId}-custodian`}>
            <Input
              id={`${formId}-custodian`}
              value={draft.custodian}
              onChange={(e) => setDraft({ ...draft, custodian: e.target.value })}
              placeholder="例如：张三"
            />
          </FormField>
          <FormField label="品牌" htmlFor={`${formId}-brand`}>
            <Input
              id={`${formId}-brand`}
              value={draft.brand}
              onChange={(e) => setDraft({ ...draft, brand: e.target.value })}
              placeholder="例如：HP / Lenovo / Kingston"
            />
          </FormField>
          <FormField label="型号" htmlFor={`${formId}-model`}>
            <Input
              id={`${formId}-model`}
              value={draft.model}
              onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              placeholder="例如：LaserJet Pro M403dn"
            />
          </FormField>
          <FormField label="序列号 (SN)" htmlFor={`${formId}-sn`}>
            <Input
              id={`${formId}-sn`}
              value={draft.serialNo}
              onChange={(e) => setDraft({ ...draft, serialNo: e.target.value })}
              placeholder="选填"
            />
          </FormField>
          <SingleSelect
            id={`${formId}-dev`}
            label="关联受管设备（可选）"
            value={String(draft.deviceId)}
            options={[
              { value: '0', label: '不绑定单机（公共 / 独立资产）' },
              ...devChoices.map((d) => ({ value: String(d.id), label: `${d.name} (#${d.id})` })),
            ]}
            onValueChange={(v) => setDraft({ ...draft, deviceId: Number(v) })}
          />
          <SingleSelect
            id={`${formId}-loc`}
            label="所属位置（可选）"
            value={String(draft.locationId)}
            options={[
              { value: '0', label: '未指定' },
              ...locChoices.map(({ item, depth }) => ({
                value: String(item.value),
                label: `${'　'.repeat(depth)}${item.label}`,
              })),
            ]}
            onValueChange={(v) => setDraft({ ...draft, locationId: Number(v) })}
          />
          <FormField label="购置日期" htmlFor={`${formId}-purchase`}>
            <Input
              id={`${formId}-purchase`}
              type="date"
              value={draft.purchaseDate}
              onChange={(e) => setDraft({ ...draft, purchaseDate: e.target.value })}
            />
          </FormField>
          <FormField label="维保到期日" htmlFor={`${formId}-warranty`}>
            <Input
              id={`${formId}-warranty`}
              type="date"
              value={draft.warrantyExpireAt}
              onChange={(e) => setDraft({ ...draft, warrantyExpireAt: e.target.value })}
            />
          </FormField>
          <FormField label="备注" htmlFor={`${formId}-remark`} className="sm:col-span-2">
            <Input
              id={`${formId}-remark`}
              value={draft.remark}
              onChange={(e) => setDraft({ ...draft, remark: e.target.value })}
              placeholder="采购单号、保修商或存放说明…"
            />
          </FormField>
        </fieldset>
        <FormActions saving={saveMutation.isPending} cancel={onClose} text={draft.id ? '保存修改' : '确认登记'} />
      </form>
    </AdminDialog>
  );
}
