import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  DEFAULT_DESKTOP_SETTINGS,
  DESKTOP_SETTINGS_STORAGE_KEY,
  loadDesktopSettings,
  type DesktopSettings,
} from './DesktopWorkspace';
import {
  ServerDesktopProtocolPanel,
  useServerDesktopConfig,
} from './desktop-protocol-controls';
import {
  DEFAULT_CONTROL_PREFERENCES,
  clearRememberedScreenSources,
  countRememberedScreenSources,
  loadControlPreferences,
  saveControlPreferences,
  type DeviceControlPreferences,
} from './control-preferences';
import { TamperProtectionPanel } from './TamperProtectionPanel';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Icon,
  SegmentedControl,
  appToast,
} from '../../components/ui';
import { PageContent, PageHeader, PageShell, SingleSelect } from '../../components/patterns';
import { useAccess } from '../../state/access';

function persistDesktopSettings(next: DesktopSettings) {
  try {
    window.localStorage.setItem(DESKTOP_SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

function SettingSwitch({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <div className="min-w-0">
        <div className="text-xs font-medium text-foreground">{label}</div>
        {hint && <div className="mt-0.5 text-[11px] text-subtle-foreground">{hint}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-state={checked ? 'checked' : 'unchecked'}
        onClick={() => onChange(!checked)}
        className="ao-switch shrink-0"
      >
        <span aria-hidden="true" className="ao-switch-thumb" />
      </button>
    </div>
  );
}

const TIMEOUT_OPTIONS = [
  { value: 15, label: '15 秒' },
  { value: 30, label: '30 秒（推荐）' },
  { value: 60, label: '60 秒' },
  { value: 120, label: '120 秒' },
  { value: 300, label: '300 秒' },
];

const CLIPBOARD_OPTIONS = [
  { value: 'off', label: '手动发送/读取（默认）' },
  { value: 'bidirectional', label: '双向自动同步' },
  { value: 'local-to-remote', label: '仅本地同步到远程' },
  { value: 'remote-to-local', label: '仅远程同步到本地' },
];

const ENCODER_OPTIONS = [
  { value: 'auto', label: '自动优先硬件编码' },
  { value: 'h264', label: 'H.264 视频流' },
  { value: 'mjpeg', label: '兼容图像流' },
];

export function DeviceControlSettingsPage() {
  const { canRoute } = useAccess();
  const [desktop, setDesktop] = useState<DesktopSettings>(() => loadDesktopSettings());
  const [control, setControl] = useState<DeviceControlPreferences>(() => loadControlPreferences());
  const [rememberedSources, setRememberedSources] = useState(() => countRememberedScreenSources());
  const {
    config: serverCfg,
    quic: quicInfo,
    saving: savingServerCfg,
    update: updateServerCfg,
  } = useServerDesktopConfig();

  function updateDesktop<K extends keyof DesktopSettings>(key: K, value: DesktopSettings[K]) {
    setDesktop((prev) => {
      const next = { ...prev, [key]: value };
      persistDesktopSettings(next);
      return next;
    });
    appToast.success('远程桌面默认配置已更新');
  }

  function updateControl<K extends keyof DeviceControlPreferences>(
    key: K,
    value: DeviceControlPreferences[K],
  ) {
    setControl((prev) => {
      const next = { ...prev, [key]: value };
      saveControlPreferences(next);
      return next;
    });
    appToast.success('设备控制偏好已保存');
  }

  function resetAll() {
    setDesktop(DEFAULT_DESKTOP_SETTINGS);
    persistDesktopSettings(DEFAULT_DESKTOP_SETTINGS);
    setControl(DEFAULT_CONTROL_PREFERENCES);
    saveControlPreferences(DEFAULT_CONTROL_PREFERENCES);
    appToast.success('已恢复设备控制默认配置');
  }

  function handleClearSources() {
    clearRememberedScreenSources();
    setRememberedSources(0);
    appToast.success('已清除全部已记住的设备屏源');
  }

  return (
    <PageShell>
      <PageHeader
        title="其他设置"
        subtitle="集中管理远程桌面默认控制参数、批量控制超时与安全确认策略，以及常用设备接入入口。"
        actions={
          <Button type="button" kind="secondary" onClick={resetAll}>
            <Icon name="refresh" size={14} />
            <span>恢复默认配置</span>
          </Button>
        }
      />

      <PageContent>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-control-settings-page="">
          {/* 1. Server-side Remote Desktop Protocol & QUIC UDP 4433 Config */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
              <div className="flex items-center gap-2">
                <CardTitle className="text-sm">服务端远程桌面协议与默认策略</CardTitle>
                {quicInfo && (
                  <Badge pill tone={quicInfo.running ? 'positive' : 'neutral'}>
                    {quicInfo.running
                      ? `QUIC ${quicInfo.address} · ${quicInfo.connectedDevices} 台在线`
                      : 'QUIC 未监听'}
                  </Badge>
                )}
              </div>
              <Link to="/ops/desktop" className="text-xs font-medium text-primary hover:underline">
                前往桌面控制
              </Link>
            </CardHeader>
            <CardContent className="space-y-4 pt-4">
              <ServerDesktopProtocolPanel
                config={serverCfg}
                saving={savingServerCfg}
                onChange={(k, v) => void updateServerCfg(k, v)}
              />

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <SingleSelect
                  label="画面编码策略（本机偏好）"
                  value={desktop.encoder}
                  options={ENCODER_OPTIONS}
                  onValueChange={(v) => updateDesktop('encoder', v)}
                />
                <SingleSelect
                  label="剪贴板同步方式"
                  value={desktop.clipboardMode}
                  options={CLIPBOARD_OPTIONS}
                  onValueChange={(v) =>
                    updateDesktop('clipboardMode', v as DesktopSettings['clipboardMode'])
                  }
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-medium text-foreground">默认目标帧率</div>
                  <div className="text-[11px] text-subtle-foreground">
                    开启新远程桌面会话时使用的默认刷新率
                  </div>
                </div>
                <SegmentedControl<'15' | '30' | '60'>
                  ariaLabel="默认目标帧率"
                  value={desktop.fps >= 60 ? '60' : desktop.fps >= 30 ? '30' : '15'}
                  onChange={(fps) => updateDesktop('fps', Number(fps))}
                  options={[
                    { value: '15', label: '15 FPS' },
                    { value: '30', label: '30 FPS' },
                    { value: '60', label: '60 FPS' },
                  ]}
                />
              </div>

              <div className="divide-y divide-border-seam border-t border-border-seam pt-1">
                <SettingSwitch
                  label="连接后默认开启键鼠控制"
                  hint="关闭后将以只读观摩模式进入远程桌面，可按需手动开启操控"
                  checked={desktop.control}
                  onChange={(v) => updateDesktop('control', v)}
                />
                <SettingSwitch
                  label="显示远程光标"
                  hint="在远程画面中渲染受控端鼠标指针位置"
                  checked={desktop.showCursor}
                  onChange={(v) => updateDesktop('showCursor', v)}
                />
                <SettingSwitch
                  label="低延迟优先传输"
                  hint="优先降低交互延迟，适合高频键鼠与局域网远程协助"
                  checked={desktop.lowLatency}
                  onChange={(v) => updateDesktop('lowLatency', v)}
                />
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-border-seam bg-surface-recessed/40 px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                    <span>设备屏源记忆</span>
                    <Badge pill tone="neutral">
                      {rememberedSources} 台设备
                    </Badge>
                  </div>
                  <div className="mt-0.5 text-[11px] text-subtle-foreground">
                    系统按浏览器 + 设备记住您上次选择的显示器或窗口源
                  </div>
                </div>
                <Button
                  type="button"
                  kind="secondary"
                  disabled={rememberedSources === 0}
                  onClick={handleClearSources}
                >
                  清除记忆
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* 2. Batch Control & Quick Links */}
          <div className="space-y-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
                <CardTitle className="text-sm">命令超时与安全策略</CardTitle>
                <Link to="/ops/schedule" className="text-xs font-medium text-primary hover:underline">
                  前往定时任务
                </Link>
              </CardHeader>
              <CardContent className="space-y-4 pt-4">
                <SingleSelect<number>
                  label="批量命令默认超时时间"
                  value={control.batchDefaultTimeoutSec}
                  options={TIMEOUT_OPTIONS}
                  hint="进入「批量控制」执行命令时自动填充的默认超时秒数"
                  onValueChange={(v) => updateControl('batchDefaultTimeoutSec', v)}
                />

                <div className="border-t border-border-seam pt-1">
                  <SettingSwitch
                    label="重启与关机操作强制二次确认"
                    hint="在设备卡片、列表或批量控制中发起重启/关机前弹出确认提示"
                    checked={control.confirmHighRiskPower}
                    onChange={(v) => updateControl('confirmHighRiskPower', v)}
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="border-b border-border-seam py-3">
                <CardTitle className="text-sm">设备接入与发布快捷入口</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-1 gap-2 pt-3 sm:grid-cols-2">
                {canRoute('deviceEnrollment') && (
                  <Link
                    to="/settings/enrollment"
                    className="flex items-center gap-3 rounded-lg border border-border-seam bg-surface-recessed/35 p-3 text-left transition-colors hover:border-border hover:bg-state-hover"
                  >
                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border-seam bg-card text-foreground">
                      <Icon name="shield" size={15} />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">设备注册与接入密码</div>
                      <div className="truncate text-[11px] text-subtle-foreground">
                        免密开关、注册令牌与接入审计
                      </div>
                    </div>
                  </Link>
                )}
                {canRoute('releases') && (
                  <Link
                    to="/settings/releases"
                    className="flex items-center gap-3 rounded-lg border border-border-seam bg-surface-recessed/35 p-3 text-left transition-colors hover:border-border hover:bg-state-hover"
                  >
                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border-seam bg-card text-foreground">
                      <Icon name="download" size={15} />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">客户端发布管理</div>
                      <div className="truncate text-[11px] text-subtle-foreground">
                        分发 Linux / Windows 客户端安装包
                      </div>
                    </div>
                  </Link>
                )}
                {canRoute('deviceScan') && (
                  <Link
                    to="/ops/scan"
                    className="flex items-center gap-3 rounded-lg border border-border-seam bg-surface-recessed/35 p-3 text-left transition-colors hover:border-border hover:bg-state-hover"
                  >
                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border-seam bg-card text-foreground">
                      <Icon name="signal" size={15} />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">局域网设备扫描</div>
                      <div className="truncate text-[11px] text-subtle-foreground">
                        自动发现并一键纳管局域网终端
                      </div>
                    </div>
                  </Link>
                )}
                {canRoute('locations') && (
                  <Link
                    to="/ops/location"
                    className="flex items-center gap-3 rounded-lg border border-border-seam bg-surface-recessed/35 p-3 text-left transition-colors hover:border-border hover:bg-state-hover"
                  >
                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border-seam bg-card text-foreground">
                      <Icon name="pin" size={15} />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-foreground">物理位置管理</div>
                      <div className="truncate text-[11px] text-subtle-foreground">
                        维护园区、楼宇、机房与机柜层级
                      </div>
                    </div>
                  </Link>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
        <div className="mt-4">
          <TamperProtectionPanel />
        </div>
      </PageContent>
    </PageShell>
  );
}
