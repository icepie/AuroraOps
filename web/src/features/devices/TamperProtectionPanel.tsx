import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  confirmRemoteUninstall,
  getDeviceTamperTOTP,
  getTamperPolicy,
  prepareRemoteUninstall,
  saveTamperPolicy,
  unlockDeviceTamper,
  type DeviceTamperTOTP,
  type UninstallPrepareData,
} from '../../api/tamper';
import { ConfirmDialog } from '../../components/patterns';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  Feedback,
  Icon,
  Input,
  SegmentedControl,
  appToast,
} from '../../components/ui';
import { useSession } from '../../state/session';
import { AdminDialog } from '../../components/patterns/FormDialog';

function copyText(text: string, label: string) {
  if (!text) return;
  navigator.clipboard
    ?.writeText(text)
    .then(() => appToast.success(`已复制${label}`))
    .catch(() => appToast.error(`复制${label}失败`));
}

/**
 * Global Anti-Uninstall & Tamper Protection Policy Card (mounted in Control Settings).
 */
export function TamperProtectionPanel() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const queryClient = useQueryClient();

  const [confirmRotate, setConfirmRotate] = useState(false);
  const [emergencyPlain, setEmergencyPlain] = useState('');
  const [countdown, setCountdown] = useState(30);

  const policyQ = useQuery({
    queryKey: ['ops-tamper-policy', session?.id],
    enabled: Boolean(token),
    refetchInterval: 15_000,
    queryFn: ({ signal }) => getTamperPolicy(token, signal),
  });

  useEffect(() => {
    if (policyQ.data?.remainingSec) {
      setCountdown(policyQ.data.remainingSec);
    }
  }, [policyQ.data?.remainingSec, policyQ.data?.orgTotpCode]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          void policyQ.refetch();
          return 30;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [policyQ]);

  const saveMutation = useMutation({
    mutationFn: (patch: Parameters<typeof saveTamperPolicy>[1]) => saveTamperPolicy(token, patch),
    onSuccess: (res) => {
      queryClient.setQueryData(['ops-tamper-policy', session?.id], res);
      if (res.emergencyCodePlain) {
        setEmergencyPlain(res.emergencyCodePlain);
      }
      const syncHint =
        typeof res.syncedOnlineDevices === 'number'
          ? `（已同步至 ${res.syncedOnlineDevices} 台在线终端）`
          : '';
      appToast.success(`防卸载策略已更新${syncHint}`);
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '保存防卸载策略失败'),
  });

  const pol = policyQ.data;

  return (
    <Card>
      <CardHeader className="border-b border-border-seam">
        <div>
          <CardTitle className="flex items-center gap-2">
            <span>防卸载与防篡改保护（2FA TOTP）</span>
            {pol && (
              <Badge dot tone={pol.enabled ? 'positive' : 'neutral'}>
                {pol.enabled ? '保护已开启' : '未开启'}
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            防止未授权停止服务、删除程序或卸载客户端；本地离线卸载与远端高危卸载均采用标准 RFC 6238 6 位 2FA 动态码校验。
          </CardDescription>
        </div>
      </CardHeader>

      <CardContent className="space-y-4 pt-4">
        {policyQ.isError ? (
          <Feedback
            tone="destructive"
            title="加载防卸载策略失败"
            retry={() => void policyQ.refetch()}
          >
            {policyQ.error instanceof Error ? policyQ.error.message : '请检查权限或网络'}
          </Feedback>
        ) : (
          <>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border-seam bg-surface-recessed px-3.5 py-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">开启客户端防卸载保护</div>
                  <div className="text-[11px] text-muted-foreground">
                    拦截未经授权的 dpkg/rpm/Uninstall.exe 卸载及服务停止操作
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(pol?.enabled)}
                  aria-label="开启客户端防卸载保护"
                  disabled={saveMutation.isPending || policyQ.isPending}
                  onClick={() => saveMutation.mutate({ enabled: !pol?.enabled })}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50 ${
                    pol?.enabled ? 'bg-primary' : 'bg-border'
                  }`}
                >
                  <span
                    className={`inline-block size-3.5 rounded-full bg-white shadow transition-transform ${
                      pol?.enabled ? 'translate-x-4.5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-border-seam bg-surface-recessed px-3.5 py-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">Linux 关键文件不可变保护 (chattr +i)</div>
                  <div className="text-[11px] text-muted-foreground">
                    通过原生 FS_IMMUTABLE_FL 保护二进制、systemd unit 与策略文件
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(pol?.immutableFiles ?? true)}
                  aria-label="Linux 关键文件不可变保护"
                  disabled={saveMutation.isPending || policyQ.isPending}
                  onClick={() =>
                    saveMutation.mutate({ immutableFiles: !(pol?.immutableFiles ?? true) })
                  }
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50 ${
                    (pol?.immutableFiles ?? true) ? 'bg-primary' : 'bg-border'
                  }`}
                >
                  <span
                    className={`inline-block size-3.5 rounded-full bg-white shadow transition-transform ${
                      (pol?.immutableFiles ?? true) ? 'translate-x-4.5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-seam px-3.5 py-3">
              <div>
                <div className="text-xs font-medium text-foreground">2FA（TOTP）密钥模式</div>
                <div className="text-[11px] text-muted-foreground">
                  组织统一模式扫码一次即可通用全网设备；按设备派生模式单机独立隔离
                </div>
              </div>
              <SegmentedControl
                ariaLabel="2FA 密钥模式"
                value={pol?.totpMode ?? 'org'}
                onChange={(v) => saveMutation.mutate({ totpMode: v as 'org' | 'per_device' })}
                options={[
                  { value: 'org', label: '组织统一 2FA（推荐）' },
                  { value: 'per_device', label: '按设备独立派生' },
                ]}
              />
            </div>

            {pol && (
              <div className="rounded-lg border border-border-seam bg-surface-recessed p-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="text-[11px] text-muted-foreground">
                      当前组织 6 位 2FA 卸载动态码（兼容 Google / Microsoft Authenticator，每 30 秒刷新）
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-2xl font-semibold tracking-[0.28em] text-foreground">
                        {pol.orgTotpCode ? `${pol.orgTotpCode.slice(0, 3)} ${pol.orgTotpCode.slice(3)}` : '------'}
                      </span>
                      <Badge tone={countdown <= 5 ? 'warning' : 'neutral'}>{countdown}s</Badge>
                      <Button
                        kind="quiet"
                        onClick={() => copyText(pol.orgTotpCode, '当前 6 位动态码')}
                      >
                        复制动态码
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-muted-foreground">
                      <span>Base32 密钥：</span>
                      <code className="rounded bg-card px-1.5 py-0.5 font-mono text-foreground">
                        {pol.secretB32}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyText(pol.secretB32, '2FA Base32 密钥')}
                        className="cursor-pointer text-primary hover:underline"
                      >
                        复制密钥
                      </button>
                      <span>·</span>
                      <button
                        type="button"
                        onClick={() => copyText(pol.otpauthUri, 'otpauth:// 绑定链接')}
                        className="cursor-pointer text-primary hover:underline"
                      >
                        复制 otpauth:// URI
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      kind="secondary"
                      disabled={saveMutation.isPending}
                      onClick={() => saveMutation.mutate({ generateEmergencyCode: true })}
                    >
                      {pol.hasEmergencyCode ? '重新生成应急恢复码' : '生成应急恢复码'}
                    </Button>
                    <Button
                      kind="secondary"
                      disabled={saveMutation.isPending}
                      onClick={() => setConfirmRotate(true)}
                    >
                      轮换 2FA 密钥
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {emergencyPlain && (
              <AlertBanner
                tone="warning"
                title="一次性静态应急恢复码（仅展示这一次，请妥善保存）"
                action={
                  <Button kind="secondary" onClick={() => copyText(emergencyPlain, '应急恢复码')}>
                    复制恢复码
                  </Button>
                }
              >
                <span className="font-mono text-xs font-semibold">{emergencyPlain}</span> — 可用于主板时钟严重漂移的离线终端应急卸载。
              </AlertBanner>
            )}
          </>
        )}
      </CardContent>

      <ConfirmDialog
        open={confirmRotate}
        title="确认轮换 2FA 密钥？"
        description="轮换后旧密钥生成的动态码将对已同步新策略的在线终端失效，管理员需在 2FA App 中重新绑定新密钥。离线终端在重新上线前仍沿用旧密钥。"
        confirmText="确认轮换"
        destructive
        pending={saveMutation.isPending}
        onCancel={() => setConfirmRotate(false)}
        onConfirm={() => {
          setConfirmRotate(false);
          saveMutation.mutate({ rotateSecret: true });
        }}
      />
    </Card>
  );
}

/**
 * Per-device Tamper Protection Actions & 2-Step Remote Uninstall Dialog (mounted in DeviceDetails).
 */
export function DeviceTamperActionsCard({
  deviceId,
  deviceName,
  online,
  onUnregistered,
}: {
  deviceId: number;
  deviceName: string;
  online: boolean;
  onUnregistered?: () => void;
}) {
  const { session } = useSession();
  const token = session?.token ?? '';

  const [totpInfo, setTotpInfo] = useState<DeviceTamperTOTP | null>(null);
  const [totpFetchedAt, setTotpFetchedAt] = useState<number>(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [prepareData, setPrepareData] = useState<UninstallPrepareData | null>(null);
  const [ackChecked, setAckChecked] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [purgeData, setPurgeData] = useState(false);
  const [unregisterDevice, setUnregisterDevice] = useState(false);
  const [reason, setReason] = useState('');

  const totpMutation = useMutation({
    mutationFn: () => getDeviceTamperTOTP(token, deviceId),
    onSuccess: (d) => {
      setTotpInfo(d);
      const ts = Date.now();
      setTotpFetchedAt(ts);
      setNowMs(ts);
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '获取 2FA 动态码失败'),
  });

  // Clear stale 2FA code when switching devices in Device Hub.
  useEffect(() => {
    setTotpInfo(null);
    setTotpFetchedAt(0);
    setPrepareData(null);
  }, [deviceId]);

  const liveRemainingSec = totpInfo
    ? Math.max(0, totpInfo.remainingSec - Math.floor((nowMs - totpFetchedAt) / 1000))
    : 0;

  // Tick every second while 2FA code is open and auto-refresh when the TOTP window rolls over.
  useEffect(() => {
    if (!totpInfo) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [totpInfo]);

  useEffect(() => {
    if (!totpInfo || !token) return;
    if (liveRemainingSec <= 0 && !totpMutation.isPending) {
      totpMutation.mutate();
    }
  }, [totpInfo, token, liveRemainingSec, totpMutation]);

  const unlockMutation = useMutation({
    mutationFn: () => unlockDeviceTamper(token, deviceId, 10, '控制台临时解除保护'),
    onSuccess: (d) => appToast.success(`已向「${d.deviceName}」下发 10 分钟临时解除保护租约`),
    onError: (err) => appToast.error(err instanceof Error ? err.message : '下发解除保护租约失败'),
  });

  const prepareMutation = useMutation({
    mutationFn: () => prepareRemoteUninstall(token, deviceId),
    onSuccess: (d) => {
      setPrepareData(d);
      setAckChecked(false);
      setConfirmTarget('');
      setTotpCode('');
      setPurgeData(false);
      setUnregisterDevice(false);
      setReason('');
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '初始化远端卸载失败'),
  });

  const confirmMutation = useMutation({
    mutationFn: () =>
      confirmRemoteUninstall(token, deviceId, {
        confirmToken: prepareData!.confirmToken,
        confirmTarget: confirmTarget.trim(),
        totpCode: totpCode.trim(),
        purgeData,
        unregisterDevice,
        reason: reason.trim(),
      }),
    onSuccess: (res) => {
      setPrepareData(null);
      appToast.success(res.message || '远端自卸载指令已下发');
      if (res.unregistered && onUnregistered) {
        onUnregistered();
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '远端卸载确认失败'),
  });

  return (
    <Card>
      <CardHeader className="border-b border-border-seam">
        <div>
          <CardTitle>防卸载保护与远端卸载</CardTitle>
          <CardDescription>
            查看本机离线 2FA 卸载码、下发 10 分钟临时解除保护租约，或通过二次确认安全远端卸载客户端。
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            kind="secondary"
            disabled={totpMutation.isPending}
            onClick={() => totpMutation.mutate()}
          >
            <Icon name="shield" size={14} />
            <span>查看本机 6 位 2FA 卸载码</span>
          </Button>
          <Button
            kind="secondary"
            disabled={!online || unlockMutation.isPending}
            onClick={() => unlockMutation.mutate()}
          >
            <span>临时解除保护（10 分钟）</span>
          </Button>
          <Button
            kind="destructive"
            disabled={!online || prepareMutation.isPending}
            onClick={() => prepareMutation.mutate()}
          >
            <Icon name="delete" size={14} />
            <span>远端卸载客户端</span>
          </Button>
        </div>

        {!online && (
          <p className="text-[11px] text-muted-foreground">
            设备当前离线：远端解锁与远端卸载不可用，请点击上方按钮获取 6 位 2FA 动态码在终端本机离线卸载。
          </p>
        )}

        {totpInfo && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-seam bg-surface-recessed px-3.5 py-2.5">
            <div className="flex items-center gap-3">
              <span className="text-xs text-muted-foreground">本机 2FA 卸载码：</span>
              <span className="font-mono text-lg font-semibold tracking-[0.22em] text-foreground">
                {totpInfo.code.slice(0, 3)} {totpInfo.code.slice(3)}
              </span>
              <Badge tone={liveRemainingSec <= 5 ? 'warning' : 'neutral'}>
                {totpMutation.isPending ? '刷新中…' : `剩余 ${liveRemainingSec}s`}
              </Badge>
            </div>
            <div className="flex items-center gap-2">
              <Button kind="quiet" onClick={() => copyText(totpInfo.code, '6 位 2FA 卸载码')}>
                复制动态码
              </Button>
              <Button kind="quiet" onClick={() => totpMutation.mutate()}>
                刷新
              </Button>
            </div>
          </div>
        )}
      </CardContent>

      {prepareData && (
        <AdminDialog
          title={`高危操作：远端卸载客户端（${prepareData.deviceName}）`}
          caption={`目标主机：${prepareData.hostname || '—'} · IP：${prepareData.ip || '—'} · 系统：${prepareData.osName || '—'}`}
          onClose={() => setPrepareData(null)}
        >
          <div className="space-y-3.5 px-5 py-4 text-xs">
            <AlertBanner tone="destructive" title="确认后客户端将在 2 秒内脱离自卸载并断开纳管通道">
              系统会自动解除防卸载保护与不可变位，停止并卸载受管客户端程序。该操作不可撤销，并会完整记入审计日志。
            </AlertBanner>

            <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border-seam bg-surface-recessed p-2.5">
              <Checkbox checked={ackChecked} onCheckedChange={(v) => setAckChecked(Boolean(v))} />
              <span>我已知晓远端卸载后将失去对该终端的远程控制能力</span>
            </label>

            <div className="space-y-1">
              <label className="block font-medium text-foreground">
                请输入目标设备名称 <span className="font-mono text-destructive">{prepareData.deviceName}</span> 以确认
              </label>
              <Input
                value={confirmTarget}
                onChange={(e) => setConfirmTarget(e.target.value)}
                placeholder={prepareData.deviceName}
              />
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-foreground">
                6 位 2FA 动态码（或应急恢复码）
              </label>
              <Input
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="例如：123456"
              />
            </div>

            <div className="space-y-1">
              <label className="block font-medium text-foreground">卸载原因（选填，写入审计日志）</label>
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="例如：设备报废退役 / 更换部门"
              />
            </div>

            <div className="flex flex-wrap gap-4 pt-1">
              <label className="flex cursor-pointer items-center gap-2">
                <Checkbox checked={purgeData} onCheckedChange={(v) => setPurgeData(Boolean(v))} />
                <span>同时清理终端本地状态与日志数据</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <Checkbox
                  checked={unregisterDevice}
                  onCheckedChange={(v) => setUnregisterDevice(Boolean(v))}
                />
                <span>同步从控制台删除该设备记录</span>
              </label>
            </div>

            <div className="flex justify-end gap-2 border-t border-border-seam pt-3">
              <Button kind="secondary" onClick={() => setPrepareData(null)}>
                取消
              </Button>
              <Button
                kind="destructive"
                disabled={
                  confirmMutation.isPending ||
                  !ackChecked ||
                  !confirmTarget.trim() ||
                  !totpCode.trim()
                }
                onClick={() => confirmMutation.mutate()}
              >
                {confirmMutation.isPending ? '正在下发…' : `确认远端卸载「${deviceName}」`}
              </Button>
            </div>
          </div>
        </AdminDialog>
      )}
    </Card>
  );
}
