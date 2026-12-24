/* Platform-exclusive management panel for Kylin (银河麒麟) and UOS (统信 UOS): license/activation, kysec / developer mode, and APT repository management. */
import { useCallback, useEffect, useState } from 'react';
import type { Device } from '../../../api/contracts';
import { createApiClient } from '../../../api/client';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Empty,
  Feedback,
  Icon,
  PendingRows,
  Textarea,
  appToast,
  cn,
} from '../../../components/ui';
import { ConfirmDialog } from '../../../components/patterns';

const request = () => createApiClient(window.location.href);

interface KylinInfo {
  osPretty?: string;
  activationStatus?: string;
  activationDetail?: string;
  kysecStatus?: string;
  kysecRaw?: string;
  aptSources?: string;
}

interface UosInfo {
  osPretty?: string;
  activationStatus?: string;
  activationDetail?: string;
  developerMode?: boolean;
  aptSources?: string;
}

const KYSEC_MODES = [
  { value: 'normal', label: '正常保护 (normal)', desc: '标准强制安全拦截模式' },
  { value: 'softmode', label: '软模式 (softmode)', desc: '放行执行并记录安全审计日志' },
  { value: 'warning', label: '警告模式 (warning)', desc: '拦截前弹窗提示用户确认' },
  { value: 'off', label: '关闭保护 (off)', desc: '临时停用 kysec 安全管控' },
] as const;

export function PlatformExclusivePanel({
  device,
  platform,
  online,
  token,
}: {
  device: Device;
  platform: 'kylin' | 'uos';
  online: boolean;
  token: string;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [kylinInfo, setKylinInfo] = useState<KylinInfo | null>(null);
  const [uosInfo, setUosInfo] = useState<UosInfo | null>(null);
  const [aptDraft, setAptDraft] = useState('');
  const [aptOutput, setAptOutput] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [pendingKysecMode, setPendingKysecMode] = useState<string | null>(null);

  const loadInfo = useCallback(async () => {
    if (!token || !device.id || !online) return;
    setLoading(true);
    setError('');
    try {
      const res = await request()<KylinInfo & UosInfo>('/opsDevice/platform/info', {
        token,
        query: { id: String(device.id), platform },
      });
      if (platform === 'kylin') {
        setKylinInfo(res);
      } else {
        setUosInfo(res);
      }
      setAptDraft(res.aptSources || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取平台专属信息失败');
    } finally {
      setLoading(false);
    }
  }, [token, device.id, online, platform]);

  useEffect(() => {
    setKylinInfo(null);
    setUosInfo(null);
    setAptOutput('');
    setError('');
    if (online) {
      void loadInfo();
    }
  }, [device.id, platform, online, loadInfo]);

  async function runKysecChange(mode: string) {
    setBusyAction('kysec');
    try {
      const res = await request()<{ message?: string }>('/opsDevice/platform/action', {
        token,
        method: 'POST',
        body: { deviceId: device.id, action: 'kylin.kysec_set', mode },
      });
      appToast.success(res.message || `kysec 已切换为 ${mode}`);
      setPendingKysecMode(null);
      void loadInfo();
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '切换 kysec 模式失败');
    } finally {
      setBusyAction('');
    }
  }

  async function runAptUpdate() {
    setBusyAction('apt_update');
    try {
      const res = await request()<{ output?: string }>('/opsDevice/platform/action', {
        token,
        method: 'POST',
        body: { deviceId: device.id, action: 'apt.update' },
      });
      setAptOutput(res.output || 'apt-get update 执行完成');
      appToast.success('软件源缓存刷新完成');
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '执行 apt-get update 失败');
    } finally {
      setBusyAction('');
    }
  }

  async function saveAptSources(runUpdate: boolean) {
    setBusyAction('apt_save');
    try {
      const res = await request()<{ message?: string; output?: string }>('/opsDevice/platform/action', {
        token,
        method: 'POST',
        body: {
          deviceId: device.id,
          action: 'apt.set_sources',
          content: aptDraft,
          runUpdate,
        },
      });
      appToast.success(res.message || 'APT 软件源已保存');
      if (res.output) setAptOutput(res.output);
      void loadInfo();
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '保存 APT 软件源失败');
    } finally {
      setBusyAction('');
    }
  }

  const title = platform === 'kylin' ? '银河麒麟（Kylin）专属管控' : '统信 UOS 专属管控';
  const info = platform === 'kylin' ? kylinInfo : uosInfo;

  if (!online) {
    return (
      <Card className="p-8">
        <Empty
          title="设备当前离线"
          text={`${title}需要通过在线客户端实时读取授权状态、安全中心与 APT 软件源。`}
        />
      </Card>
    );
  }

  if (loading && !info) {
    return (
      <Card className="p-4">
        <PendingRows label={`正在读取${title}状态…`} />
      </Card>
    );
  }

  if (error && !info) {
    return (
      <Feedback title={`无法读取${title}`} retry={() => void loadInfo()}>
        {error}
      </Feedback>
    );
  }

  return (
    <div className="space-y-4" data-platform-exclusive-panel={platform}>
      {/* Activation & System Identity */}
      <Card className="overflow-hidden">
        <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-2.5">
          <div className="flex items-center gap-2">
            <CardTitle className="text-xs font-semibold">{title}</CardTitle>
            {info?.activationStatus && (
              <Badge
                pill
                tone={info.activationStatus.includes('已激活') ? 'positive' : 'warning'}
              >
                {info.activationStatus}
              </Badge>
            )}
            {platform === 'uos' && uosInfo && (
              <Badge pill tone={uosInfo.developerMode ? 'info' : 'neutral'}>
                {uosInfo.developerMode ? '开发者模式已开启' : '开发者模式未开启'}
              </Badge>
            )}
          </div>
          <Button kind="secondary" disabled={loading} onClick={() => void loadInfo()}>
            <Icon name="refresh" size={13} className={cn(loading && 'animate-spin')} />
            <span>刷新状态</span>
          </Button>
        </CardHeader>
        <CardContent className="space-y-2.5 p-4 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">系统发行版：</span>
            <span className="font-medium text-foreground">
              {info?.osPretty || device.osName || '未知'}
            </span>
          </div>
          {info?.activationDetail && (
            <pre className="max-h-40 overflow-auto rounded-lg border border-border-seam bg-surface-recessed p-3 font-mono text-2xs leading-5 text-muted-foreground whitespace-pre-wrap">
              {info.activationDetail}
            </pre>
          )}
        </CardContent>
      </Card>

      {/* Kylin kysec Security Center */}
      {platform === 'kylin' && (
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-2.5">
            <div className="flex items-center gap-2">
              <CardTitle className="text-xs font-semibold">麒麟安全中心（kysec）</CardTitle>
              {kylinInfo?.kysecStatus && (
                <Badge tone="info">{kylinInfo.kysecStatus}</Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-3 p-4">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {KYSEC_MODES.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() => setPendingKysecMode(m.value)}
                  className="cursor-pointer rounded-lg border border-border-seam bg-surface-recessed p-3 text-left transition-colors hover:border-primary/50 hover:bg-state-hover disabled:opacity-50"
                >
                  <div className="text-xs font-medium text-foreground">{m.label}</div>
                  <div className="mt-0.5 text-2xs text-muted-foreground">{m.desc}</div>
                </button>
              ))}
            </div>
            {kylinInfo?.kysecRaw && (
              <pre className="max-h-36 overflow-auto rounded-lg border border-border-seam bg-surface-recessed p-3 font-mono text-2xs leading-5 text-muted-foreground whitespace-pre-wrap">
                {kylinInfo.kysecRaw}
              </pre>
            )}
          </CardContent>
        </Card>
      )}

      {/* APT Sources Management */}
      <Card className="overflow-hidden">
        <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-2.5">
          <CardTitle className="text-xs font-semibold">
            APT 软件源配置（/etc/apt/sources.list）
          </CardTitle>
          <div className="flex items-center gap-2">
            <Button
              kind="secondary"
              disabled={Boolean(busyAction)}
              onClick={() => void runAptUpdate()}
            >
              <Icon name="refresh" size={13} className={cn(busyAction === 'apt_update' && 'animate-spin')} />
              <span>{busyAction === 'apt_update' ? '刷新中…' : '执行 apt update'}</span>
            </Button>
            <Button
              kind="primary"
              disabled={Boolean(busyAction)}
              onClick={() => void saveAptSources(true)}
            >
              <Icon name="check" size={13} />
              <span>{busyAction === 'apt_save' ? '保存中…' : '保存并刷新源'}</span>
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 p-4">
          <AlertBanner tone="info" icon={<Icon name="info" size={14} />}>
            保存时将自动备份原文件至 <code className="font-mono">/etc/apt/sources.list.auroraops.bak</code>，便于内网源切换与回滚。
          </AlertBanner>
          <Textarea
            value={aptDraft}
            onChange={(e) => setAptDraft(e.target.value)}
            rows={8}
            placeholder="# /etc/apt/sources.list"
            className="font-mono text-xs leading-5"
          />
          {aptOutput && (
            <pre className="max-h-48 overflow-auto rounded-lg border border-border-seam bg-surface-recessed p-3 font-mono text-2xs leading-5 text-muted-foreground whitespace-pre-wrap">
              {aptOutput}
            </pre>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(pendingKysecMode)}
        title={`切换麒麟安全中心 kysec 模式为 ${pendingKysecMode ?? ''}`}
        description={`确认在终端「${device.name}」执行 setstatus 切换安全策略？该高敏操作将即时生效。`}
        confirmText="确认切换"
        destructive={pendingKysecMode === 'off'}
        onCancel={() => setPendingKysecMode(null)}
        onConfirm={() => {
          if (pendingKysecMode) void runKysecChange(pendingKysecMode);
        }}
      />
    </div>
  );
}
