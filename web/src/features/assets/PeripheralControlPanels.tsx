import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  deletePeripheralWhitelist,
  getPeripheralControlPolicy,
  grantPeripheralTempAllow,
  listPeripheralEvents,
  listPeripheralTempAllows,
  listPeripheralWhitelist,
  revokePeripheralTempAllow,
  savePeripheralControlPolicy,
  savePeripheralWhitelist,
  type PeripheralAuditEvent,
  type PeripheralControlMode,
  type PeripheralControlRule,
  type PeripheralWhitelistItem,
} from '../../api/inventory';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Feedback,
  Icon,
  IconButton,
  Input,
  PendingRows,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  appToast,
} from '../../components/ui';
import { AdminDialog, FilterDropdown, FormActions, FormField, SearchField } from '../../components/patterns';
import { timeLabel } from '../../lib/device-format';

export const PERIPHERAL_CONTROL_CATEGORIES: Array<{
  category: string;
  label: string;
  description: string;
  supportsReadOnly: boolean;
}> = [
  {
    category: 'usb_storage',
    label: 'U 盘 / 移动存储',
    description: 'U 盘、移动硬盘、读卡器等大容量 USB 存储设备',
    supportsReadOnly: true,
  },
  {
    category: 'mtp_ptp',
    label: '手机 / 媒体传输 (MTP/PTP)',
    description: 'Android / iOS 手机 USB 传文件与相机媒体传输协议',
    supportsReadOnly: false,
  },
  {
    category: 'usb_network',
    label: '便携网络设备 / 手机热点',
    description: '手机 USB 共享网络（RNDIS/CDC-ECM）、随身 Wi-Fi 与 USB 网卡',
    supportsReadOnly: false,
  },
  {
    category: 'printer',
    label: 'USB 本地打印机',
    description: '通过 USB 接口直连终端的本地打印机与复合机',
    supportsReadOnly: false,
  },
  {
    category: 'optical_drive',
    label: '光驱 (CD/DVD)',
    description: '内置或外置 USB 光驱与刻录机',
    supportsReadOnly: true,
  },
  {
    category: 'bluetooth',
    label: '蓝牙外设',
    description: 'USB 蓝牙适配器与蓝牙文件传输通道',
    supportsReadOnly: false,
  },
  {
    category: 'camera_audio',
    label: '摄像头 / 录音设备',
    description: '外接 UVC 摄像头、USB 麦克风与录音外设',
    supportsReadOnly: false,
  },
  {
    category: 'usb_device',
    label: '其他 USB 外设',
    description: '扫码枪、USB 串口与其他未归类外设（键鼠 HID 与 UKey 自动豁免）',
    supportsReadOnly: false,
  },
];

const CATEGORY_LABEL_MAP: Record<string, string> = Object.fromEntries(
  PERIPHERAL_CONTROL_CATEGORIES.map((c) => [c.category, c.label]),
);

const ACTION_META: Record<string, { label: string; tone: 'positive' | 'warning' | 'destructive' | 'info' | 'neutral' }> = {
  plugged: { label: '接入', tone: 'info' },
  unplugged: { label: '拔出', tone: 'neutral' },
  blocked: { label: '已拦截', tone: 'destructive' },
  readonly: { label: '只读保护', tone: 'warning' },
  allowed: { label: '白名单放行', tone: 'positive' },
  temp_allowed: { label: '临时放行', tone: 'positive' },
};

const MODE_LABELS: Record<string, string> = {
  audit_only: '仅审计',
  read_only: '只读',
  whitelist_only: '仅白名单',
  block_all: '禁止接入',
  temp_allow: '临时放行',
};

export function PeripheralPolicyPanel({
  token,
  canManage,
  scopeType,
  scopeId,
  scopeLabel,
}: {
  token: string;
  canManage: boolean;
  scopeType: 'global' | 'location' | 'department' | 'device';
  scopeId: number;
  scopeLabel: string;
}) {
  const queryClient = useQueryClient();
  const policyQ = useQuery({
    queryKey: ['peripheral-control-policy', scopeType, scopeId],
    queryFn: ({ signal }) => getPeripheralControlPolicy(token, scopeType, scopeId, signal),
  });

  const [overrideEnabled, setOverrideEnabled] = useState(true);
  const [preferKylinKsc, setPreferKylinKsc] = useState(true);
  const [rules, setRules] = useState<Record<string, PeripheralControlMode>>({});
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    const p = policyQ.data;
    if (!p) return;
    setOverrideEnabled(p.scopeType === 'global' ? true : p.enabled);
    setPreferKylinKsc(p.preferKylinKsc);
    const map: Record<string, PeripheralControlMode> = {};
    for (const r of p.rules) {
      map[r.category] = r.mode;
    }
    setRules(map);
  }, [policyQ.data]);

  const strictCategories = useMemo(
    () =>
      PERIPHERAL_CONTROL_CATEGORIES.filter((c) => {
        const m = rules[c.category] ?? 'audit_only';
        return m === 'whitelist_only' || m === 'block_all';
      }),
    [rules],
  );

  const saveMutation = useMutation({
    mutationFn: () => {
      const payloadRules: PeripheralControlRule[] = PERIPHERAL_CONTROL_CATEGORIES.map((c) => ({
        category: c.category,
        mode: rules[c.category] ?? 'audit_only',
      }));
      return savePeripheralControlPolicy(token, {
        scopeType,
        scopeId,
        enabled: scopeType === 'global' ? true : overrideEnabled,
        preferKylinKsc,
        rules: payloadRules,
      });
    },
    onSuccess: (res) => {
      setConfirmOpen(false);
      appToast.success(
        `外设管控策略已保存并推送至 ${res.pushedCount}/${res.affectedOnline} 台在线终端`,
      );
      for (const k of ['peripheral-control-policy', 'peripheral-control-summary']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '保存外设管控策略失败'),
  });

  function handleSaveClick() {
    if ((scopeType === 'global' || overrideEnabled) && strictCategories.length > 0) {
      setConfirmOpen(true);
    } else {
      saveMutation.mutate();
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-sm">外设接入管控策略</CardTitle>
            <Badge pill tone={scopeType === 'global' ? 'info' : 'neutral'}>
              生效范围：{scopeLabel}
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            基于 OS 原生机制（Linux udev / sysfs、银河麒麟安全中心优先联动、Windows 注册表）控制外设接入，默认仅审计。
          </p>
        </div>
        {canManage && (
          <Button
            type="button"
            kind="primary"
            disabled={saveMutation.isPending || policyQ.isPending}
            onClick={handleSaveClick}
          >
            <Icon name="check" size={14} />
            <span>{saveMutation.isPending ? '保存下发中…' : '保存并下发策略'}</span>
          </Button>
        )}
      </CardHeader>

      <CardContent className="space-y-4 p-4">
        {policyQ.isPending ? (
          <PendingRows label="正在加载当前范围的外设管控策略" />
        ) : policyQ.isError ? (
          <Feedback title="无法读取外设管控策略" retry={() => void policyQ.refetch()}>
            {policyQ.error.message}
          </Feedback>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-seam bg-surface-recessed/60 px-3.5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-4">
                {scopeType !== 'global' && (
                  <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-foreground">
                    <Checkbox
                      checked={overrideEnabled}
                      disabled={!canManage}
                      onCheckedChange={setOverrideEnabled}
                    />
                    <span>为此范围启用自定义覆盖（取消勾选则继承上级 / 全局策略）</span>
                  </label>
                )}
                <label className="inline-flex cursor-pointer items-center gap-2 text-foreground">
                  <Checkbox
                    checked={preferKylinKsc}
                    disabled={!canManage || (scopeType !== 'global' && !overrideEnabled)}
                    onCheckedChange={setPreferKylinKsc}
                  />
                  <span>银河麒麟终端优先检测并联动麒麟安全中心</span>
                </label>
              </div>
              <span className="text-[11px] text-muted-foreground">
                防锁死硬豁免：键盘/鼠标 HID、USB Hub、智能卡/UKey 始终放行
              </span>
            </div>

            <div className="divide-y divide-border-seam overflow-hidden rounded-lg border border-border-seam">
              {PERIPHERAL_CONTROL_CATEGORIES.map((item) => {
                const mode = rules[item.category] ?? 'audit_only';
                const disabled = !canManage || (scopeType !== 'global' && !overrideEnabled);
                const opts: Array<{ value: PeripheralControlMode; label: string }> = [
                  { value: 'audit_only', label: '仅审计' },
                  ...(item.supportsReadOnly
                    ? [{ value: 'read_only' as const, label: '只读' }]
                    : []),
                  { value: 'whitelist_only', label: '仅白名单' },
                  { value: 'block_all', label: '禁止接入' },
                ];
                return (
                  <div
                    key={item.category}
                    className="flex flex-col gap-2.5 bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-foreground">{item.label}</span>
                        {mode !== 'audit_only' && (
                          <Badge
                            pill
                            tone={
                              mode === 'block_all'
                                ? 'destructive'
                                : mode === 'whitelist_only'
                                  ? 'warning'
                                  : 'info'
                            }
                          >
                            {MODE_LABELS[mode]}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">{item.description}</p>
                    </div>
                    <div className={disabled ? 'shrink-0 pointer-events-none opacity-60' : 'shrink-0'}>
                      <SegmentedControl<PeripheralControlMode>
                        ariaLabel={`${item.label}管控模式`}
                        value={mode}
                        onChange={(next) =>
                          setRules((prev) => ({
                            ...prev,
                            [item.category]: next,
                          }))
                        }
                        options={opts}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {policyQ.data?.updatedAt && (
              <div className="text-right text-[11px] text-muted-foreground">
                最近更新：{timeLabel(policyQ.data.updatedAt)}
                {policyQ.data.updatedBy ? ` · 操作人：${policyQ.data.updatedBy}` : ''}
              </div>
            )}
          </>
        )}
      </CardContent>

      {confirmOpen && (
        <AdminDialog
          title="确认下发严格外设管控策略"
          caption={`当前范围「${scopeLabel}」包含 ${strictCategories.length} 项拦截/白名单规则`}
          onClose={() => setConfirmOpen(false)}
          pending={saveMutation.isPending}
        >
          <form
            className="space-y-3 text-xs text-foreground"
            onSubmit={(e) => {
              e.preventDefault();
              saveMutation.mutate();
            }}
          >
            <p className="leading-relaxed text-muted-foreground">
              下发后，受影响在线终端将立即应用规则，未在白名单内的受控外设将被禁用或阻止挂载（键盘、鼠标、USB Hub 与已登记 UKey 已硬豁免）。
            </p>
            <div className="flex flex-wrap gap-1.5">
              {strictCategories.map((c) => (
                <Badge key={c.category} pill tone={rules[c.category] === 'block_all' ? 'destructive' : 'warning'}>
                  {c.label}：{MODE_LABELS[rules[c.category] ?? 'audit_only']}
                </Badge>
              ))}
            </div>
            <FormActions
              saving={saveMutation.isPending}
              cancel={() => setConfirmOpen(false)}
              text="确认保存并下发"
            />
          </form>
        </AdminDialog>
      )}
    </Card>
  );
}

export function PeripheralWhitelistPanel({
  token,
  canManage,
  prefill,
  onClearPrefill,
}: {
  token: string;
  canManage: boolean;
  prefill?: { category: string; label: string; vid: string; pid: string; serialNo: string } | null;
  onClearPrefill?: () => void;
}) {
  const queryClient = useQueryClient();
  const [catFilter, setCatFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);

  const [formCategory, setFormCategory] = useState('usb_storage');
  const [formLabel, setFormLabel] = useState('');
  const [formVid, setFormVid] = useState('');
  const [formPid, setFormPid] = useState('');
  const [formSerial, setFormSerial] = useState('');
  const [formRemark, setFormRemark] = useState('');

  useEffect(() => {
    if (!prefill) return;
    setFormCategory(prefill.category || 'usb_storage');
    setFormLabel(prefill.label || '');
    setFormVid(prefill.vid || '');
    setFormPid(prefill.pid || '');
    setFormSerial(prefill.serialNo || '');
    setFormRemark('');
    setDialogOpen(true);
  }, [prefill]);

  const listQ = useQuery({
    queryKey: ['peripheral-whitelist', catFilter, keyword],
    queryFn: ({ signal }) => listPeripheralWhitelist(token, { category: catFilter, keyword }, signal),
  });

  const saveMut = useMutation({
    mutationFn: () =>
      savePeripheralWhitelist(token, {
        category: formCategory,
        label: formLabel.trim() || formSerial.trim() || `USB ${formVid}:${formPid}`,
        vid: formVid.trim(),
        pid: formPid.trim(),
        serialNo: formSerial.trim(),
        scopeType: 'global',
        scopeId: 0,
        enabled: true,
        remark: formRemark.trim(),
      }),
    onSuccess: () => {
      appToast.success('已加入外设白名单并同步在线终端');
      setDialogOpen(false);
      onClearPrefill?.();
      for (const k of ['peripheral-whitelist', 'peripheral-control-summary']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '保存白名单失败'),
  });

  const toggleMut = useMutation({
    mutationFn: (item: PeripheralWhitelistItem) =>
      savePeripheralWhitelist(token, {
        ...item,
        enabled: !item.enabled,
      }),
    onSuccess: () => {
      for (const k of ['peripheral-whitelist', 'peripheral-control-summary']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '切换白名单状态失败'),
  });

  const delMut = useMutation({
    mutationFn: (id: number) => deletePeripheralWhitelist(token, id),
    onSuccess: () => {
      appToast.success('已删除白名单记录');
      for (const k of ['peripheral-whitelist', 'peripheral-control-summary']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '删除失败'),
  });

  const rows = listQ.data?.list ?? [];

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam">
        <div className="flex items-center gap-2">
          <CardTitle className="text-sm">外设硬件白名单库</CardTitle>
          <Badge pill tone="neutral">{rows.length} 条</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              setKeyword(searchInput.trim());
            }}
          >
            <SearchField
              value={searchInput}
              onChange={setSearchInput}
              onClear={() => {
                setSearchInput('');
                setKeyword('');
              }}
              placeholder="搜名称、VID:PID 或序列号…"
              ariaLabel="搜索外设白名单"
            />
            <FilterDropdown
              label="类别"
              value={catFilter}
              options={[
                { value: 'all', label: '全部类别' },
                ...PERIPHERAL_CONTROL_CATEGORIES.map((c) => ({ value: c.category, label: c.label })),
              ]}
              onSelect={setCatFilter}
            />
          </form>
          {canManage && (
            <Button
              type="button"
              kind="primary"
              onClick={() => {
                setFormCategory('usb_storage');
                setFormLabel('');
                setFormVid('');
                setFormPid('');
                setFormSerial('');
                setFormRemark('');
                setDialogOpen(true);
              }}
            >
              <Icon name="plus" size={14} />
              <span>新增白名单</span>
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {listQ.isPending ? (
          <PendingRows label="正在加载白名单库" />
        ) : listQ.isError ? (
          <div className="p-4">
            <Feedback title="无法加载白名单" retry={() => void listQ.refetch()}>
              {listQ.error.message}
            </Feedback>
          </div>
        ) : rows.length === 0 ? (
          <div className="p-4">
            <Feedback tone="info" title="暂无白名单记录">
              可在「外设清单」中对任意已发现外设一键加入白名单，或点击右上角手动录入 VID:PID 与硬件序列号。
            </Feedback>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border-seam bg-surface-recessed-solid text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">备注名称</th>
                  <th className="px-3 py-2.5 font-medium">外设类别</th>
                  <th className="px-3 py-2.5 font-medium">VID:PID</th>
                  <th className="px-3 py-2.5 font-medium">硬件序列号</th>
                  <th className="px-3 py-2.5 font-medium">状态</th>
                  {canManage && <th className="px-4 py-2.5 text-right font-medium">操作</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border-seam">
                {rows.map((w) => (
                  <tr key={w.id} className="hover:bg-state-hover/50">
                    <td className="px-4 py-2.5 font-medium text-foreground">
                      <div>{w.label}</div>
                      {w.remark && <div className="text-[11px] font-normal text-muted-foreground">{w.remark}</div>}
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge pill tone="neutral">{CATEGORY_LABEL_MAP[w.category] ?? w.category}</Badge>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px]">
                      {w.vid || w.pid ? `${w.vid || '*'}:${w.pid || '*'}` : '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px]">{w.serialNo || '不限序列号'}</td>
                    <td className="px-3 py-2.5">
                      <Badge pill tone={w.enabled ? 'positive' : 'neutral'}>
                        {w.enabled ? '已启用' : '已停用'}
                      </Badge>
                    </td>
                    {canManage && (
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            type="button"
                            kind="quiet"
                            onClick={() => toggleMut.mutate(w)}
                            disabled={toggleMut.isPending}
                          >
                            {w.enabled ? '停用' : '启用'}
                          </Button>
                          <Button
                            type="button"
                            kind="quiet"
                            className="text-destructive-text"
                            onClick={() => delMut.mutate(w.id)}
                            disabled={delMut.isPending}
                          >
                            删除
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>

      {dialogOpen && (
        <AdminDialog
          title="加入外设白名单"
          caption="填妥 VID:PID 或硬件序列号后保存，策略将自动同步至在线终端。"
          onClose={() => {
            setDialogOpen(false);
            onClearPrefill?.();
          }}
          pending={saveMut.isPending}
        >
          <form
            className="admin-editor"
            onSubmit={(e) => {
              e.preventDefault();
              saveMut.mutate();
            }}
          >
            <FormField label="外设类别" htmlFor="wl-cat">
              <Select value={formCategory} onValueChange={setFormCategory}>
                <SelectTrigger id="wl-cat" aria-label="外设类别" className="h-9 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PERIPHERAL_CONTROL_CATEGORIES.map((c) => (
                    <SelectItem key={c.category} value={c.category}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField label="备注名称" htmlFor="wl-label">
              <Input
                id="wl-label"
                data-dialog-focus
                value={formLabel}
                onChange={(e) => setFormLabel(e.target.value)}
                placeholder="例如：运维部应急U盘-01"
              />
            </FormField>
            <div className="grid grid-cols-2 gap-3">
              <FormField label="厂商 VID（选填）" htmlFor="wl-vid">
                <Input
                  id="wl-vid"
                  value={formVid}
                  onChange={(e) => setFormVid(e.target.value)}
                  placeholder="例如：0781"
                />
              </FormField>
              <FormField label="产品 PID（选填）" htmlFor="wl-pid">
                <Input
                  id="wl-pid"
                  value={formPid}
                  onChange={(e) => setFormPid(e.target.value)}
                  placeholder="例如：5583"
                />
              </FormField>
            </div>
            <FormField label="硬件序列号（推荐精确匹配）" htmlFor="wl-serial">
              <Input
                id="wl-serial"
                value={formSerial}
                onChange={(e) => setFormSerial(e.target.value)}
                placeholder="例如：4C530001230415112345"
              />
            </FormField>
            <FormField label="说明备注" htmlFor="wl-remark">
              <Input
                id="wl-remark"
                value={formRemark}
                onChange={(e) => setFormRemark(e.target.value)}
                placeholder="使用人或用途说明"
              />
            </FormField>
            <FormActions
              saving={saveMut.isPending}
              cancel={() => {
                setDialogOpen(false);
                onClearPrefill?.();
              }}
              text="保存白名单"
            />
          </form>
        </AdminDialog>
      )}
    </Card>
  );
}

export function PeripheralAuditEventsPanel({
  token,
  canManage,
  locationId,
  departmentId,
  onAddWhitelistFromEvent,
}: {
  token: string;
  canManage: boolean;
  locationId?: number;
  departmentId?: number;
  onAddWhitelistFromEvent: (ev: PeripheralAuditEvent) => void;
}) {
  const queryClient = useQueryClient();
  const [actionFilter, setActionFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');

  const eventsQ = useQuery({
    queryKey: ['peripheral-audit-events', actionFilter, keyword, locationId, departmentId],
    queryFn: ({ signal }) =>
      listPeripheralEvents(
        token,
        { action: actionFilter, keyword, locationId, departmentId, limit: 100 },
        signal,
      ),
  });

  const tempAllowsQ = useQuery({
    queryKey: ['peripheral-temp-allows'],
    queryFn: ({ signal }) => listPeripheralTempAllows(token, signal),
  });

  const tempAllowMut = useMutation({
    mutationFn: (ev: PeripheralAuditEvent) =>
      grantPeripheralTempAllow(token, {
        deviceId: ev.deviceId,
        durationMinutes: 30,
        categories: [ev.category],
        reason: `审计快捷临时放行（${ev.displayName || ev.category}）`,
      }),
    onSuccess: () => {
      appToast.success('已为该终端临时放行 30 分钟');
      for (const k of ['peripheral-temp-allows', 'peripheral-audit-events', 'peripheral-control-summary']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '临时放行失败'),
  });

  const revokeMut = useMutation({
    mutationFn: (id: number) => revokePeripheralTempAllow(token, { id }),
    onSuccess: () => {
      appToast.success('已提前收回临时放行');
      for (const k of ['peripheral-temp-allows', 'peripheral-control-summary']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '收回失败'),
  });

  const activeTempAllows = tempAllowsQ.data?.list ?? [];
  const events = eventsQ.data?.list ?? [];

  return (
    <div className="space-y-3">
      {activeTempAllows.length > 0 && (
        <Card className="border-primary/30 bg-primary/5">
          <CardContent className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
            <div className="space-y-1">
              <div className="font-semibold text-foreground">
                当前临时放行中（{activeTempAllows.length} 台终端）
              </div>
              <div className="flex flex-wrap gap-2">
                {activeTempAllows.map((ta) => (
                  <span
                    key={ta.id}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border-seam bg-card px-2 py-1"
                  >
                    <span className="font-medium text-foreground">{ta.deviceName || `#${ta.deviceId}`}</span>
                    <span className="text-muted-foreground">至 {timeLabel(ta.expiresAt)}</span>
                    {canManage && (
                      <button
                        type="button"
                        className="ml-1 font-medium text-destructive-text hover:underline"
                        onClick={() => revokeMut.mutate(ta.id)}
                      >
                        提前收回
                      </button>
                    )}
                  </span>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam">
          <div className="flex items-center gap-2">
            <CardTitle className="text-sm">外设插拔与拦截审计</CardTitle>
            <Badge pill tone="neutral">{events.length} 条</Badge>
          </div>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              setKeyword(searchInput.trim());
            }}
          >
            <SearchField
              value={searchInput}
              onChange={setSearchInput}
              onClear={() => {
                setSearchInput('');
                setKeyword('');
              }}
              placeholder="搜终端、外设名、VID:PID 或序列号…"
              ariaLabel="搜索插拔审计事件"
            />
            <FilterDropdown
              label="动作"
              value={actionFilter}
              options={[
                { value: 'all', label: '全部动作' },
                { value: 'blocked', label: '已拦截' },
                { value: 'readonly', label: '只读保护' },
                { value: 'plugged', label: '正常接入' },
                { value: 'temp_allowed', label: '临时放行' },
              ]}
              onSelect={setActionFilter}
            />
            <IconButton
              icon="refresh"
              label="刷新审计事件"
              onClick={() => void eventsQ.refetch()}
              disabled={eventsQ.isFetching}
              spinning={eventsQ.isFetching}
            />
          </form>
        </CardHeader>

        <CardContent className="p-0">
          {eventsQ.isPending ? (
            <PendingRows label="正在加载外设插拔与拦截日志" />
          ) : eventsQ.isError ? (
            <div className="p-4">
              <Feedback title="无法加载插拔审计" retry={() => void eventsQ.refetch()}>
                {eventsQ.error.message}
              </Feedback>
            </div>
          ) : events.length === 0 ? (
            <div className="p-4">
              <Feedback tone="info" title="暂无外设插拔或拦截事件">
                终端实时监听内核热插拔（Netlink / USB 事件），发生外设接入、只读保护或拦截后会自动在此记录。
              </Feedback>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border-seam bg-surface-recessed-solid text-muted-foreground">
                    <th className="px-4 py-2.5 font-medium">发生时间</th>
                    <th className="px-3 py-2.5 font-medium">终端</th>
                    <th className="px-3 py-2.5 font-medium">动作</th>
                    <th className="px-3 py-2.5 font-medium">外设与指纹</th>
                    <th className="px-3 py-2.5 font-medium">命中策略 / 说明</th>
                    {canManage && <th className="px-4 py-2.5 text-right font-medium">快捷处理</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-seam">
                  {events.map((ev) => {
                    const meta = ACTION_META[ev.action] ?? { label: ev.action, tone: 'neutral' as const };
                    return (
                      <tr key={ev.id} className="hover:bg-state-hover/50">
                        <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground tabular-nums">
                          {timeLabel(ev.occurredAt)}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-foreground">{ev.deviceName || `#${ev.deviceId}`}</div>
                          <div className="text-[11px] text-muted-foreground">{ev.ip || ev.hostname}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge pill tone={meta.tone}>{meta.label}</Badge>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-foreground">{ev.displayName || CATEGORY_LABEL_MAP[ev.category] || ev.category}</div>
                          <div className="font-mono text-[11px] text-muted-foreground">
                            {ev.vid || ev.pid ? `${ev.vid}:${ev.pid}` : ''}
                            {ev.serialNo ? ` · ${ev.serialNo}` : ''}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-muted-foreground">
                          <div>{MODE_LABELS[ev.policyMode] ?? ev.policyMode ?? '—'}</div>
                          {ev.message && <div className="text-[11px]">{ev.message}</div>}
                        </td>
                        {canManage && (
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {(ev.vid || ev.serialNo) && (
                                <Button
                                  type="button"
                                  kind="quiet"
                                  onClick={() => onAddWhitelistFromEvent(ev)}
                                >
                                  加白名单
                                </Button>
                              )}
                              {ev.action === 'blocked' && (
                                <Button
                                  type="button"
                                  kind="secondary"
                                  disabled={tempAllowMut.isPending}
                                  onClick={() => tempAllowMut.mutate(ev)}
                                >
                                  临时放行 30m
                                </Button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
