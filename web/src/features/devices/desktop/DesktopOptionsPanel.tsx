/* Collapsible display & control options panel for DesktopWorkspace. */
import { SingleSelect } from '../../../components/patterns';
import { Button, Icon, Input, cn } from '../../../components/ui';
import type { DesktopFrameMeta } from '../desktop-frame';
import type { DesktopSessionOptions } from '../desktop-session-options';
import { clampFloat, clampInt, type DesktopSettings } from '../desktop-settings';
import type { ClipCaps, WeylusSelectOption } from '../desktop-weylus';
import type { DesktopProtocolKind } from '../protocols';
import { AirhandControls } from '../protocols/AirhandControls';
import type { DesktopScaleMode } from '../protocols/DesktopZoomControl';
import { InlineSwitch } from './InlineSwitch';
import { SPECIAL_KEYS, type DesktopState, type SpecialKeyCombo } from './desktop-helpers';

export interface DesktopOptionsPanelProps {
  protocol: DesktopProtocolKind;
  state: DesktopState;
  settings: DesktopSettings;
  updateSettings: (patch: Partial<DesktopSettings>) => void;
  sessionOpts: DesktopSessionOptions;
  updateSessionOpts: (patch: Partial<DesktopSessionOptions>) => void;
  sourceSelectOptions: Array<{ value: string; label: string }>;
  selectedSourceValue: string;
  onSelectSource: (val: string) => void;
  weylusEncoders: WeylusSelectOption[];
  weylusPointerOpts: WeylusSelectOption[];
  weylusKeyboardOpts: WeylusSelectOption[];
  onRefreshWeylusSources: () => void;
  onSendWeylusConfig: () => void;
  gpuScaleLabel: string;
  airhandQuality: Parameters<typeof AirhandControls>[0]['quality'];
  airhandMaxFps: number;
  onUpdateAirhandQuality: Parameters<typeof AirhandControls>[0]['update'];
  onRequestAirhandKeyframe: () => void;
  fpsDraft: string;
  setFpsDraft: (v: string) => void;
  qualityDraft: string;
  setQualityDraft: (v: string) => void;
  maxWidthDraft: string;
  setMaxWidthDraft: (v: string) => void;
  maxHeightDraft: string;
  setMaxHeightDraft: (v: string) => void;
  meta: DesktopFrameMeta | null;
  onToggleControl: (control: boolean) => void;
  scaleMode: DesktopScaleMode;
  onScaleModeChange: (mode: DesktopScaleMode) => void;
  clipCaps: ClipCaps | null;
  clipStatus: string;
  controlling: boolean;
  onSendSpecialKeyCombo: (combo: SpecialKeyCombo) => void;
}

export function DesktopOptionsPanel({
  protocol,
  state,
  settings,
  updateSettings,
  sessionOpts,
  updateSessionOpts,
  sourceSelectOptions,
  selectedSourceValue,
  onSelectSource,
  weylusEncoders,
  weylusPointerOpts,
  weylusKeyboardOpts,
  onRefreshWeylusSources,
  onSendWeylusConfig,
  gpuScaleLabel,
  airhandQuality,
  airhandMaxFps,
  onUpdateAirhandQuality,
  onRequestAirhandKeyframe,
  fpsDraft,
  setFpsDraft,
  qualityDraft,
  setQualityDraft,
  maxWidthDraft,
  setMaxWidthDraft,
  maxHeightDraft,
  setMaxHeightDraft,
  meta,
  onToggleControl,
  scaleMode,
  onScaleModeChange,
  clipCaps,
  clipStatus,
  controlling,
  onSendSpecialKeyCombo,
}: DesktopOptionsPanelProps) {
  return (
    <div
      data-desktop-options-panel=""
      className="flex max-h-[38vh] flex-wrap items-center gap-x-3.5 gap-y-2 overflow-auto border-b border-border-seam bg-background px-3.5 py-2.5 text-xs"
    >
      {/* Source selector */}
      {sourceSelectOptions.length > 0 && (
        <SingleSelect
          label="画面来源"
          layout="inline"
          size="compact"
          value={selectedSourceValue}
          options={sourceSelectOptions}
          onValueChange={onSelectSource}
        />
      )}

      {/* Weylus primary controls */}
      {protocol === 'weylus' && (
        <>
          <SingleSelect
            label="视频编码"
            layout="inline"
            size="compact"
            value={settings.encoder}
            options={weylusEncoders}
            onValueChange={(encoder) => updateSettings({ encoder })}
          />
          <Button
            kind="quiet"
            disabled={state !== 'connected'}
            onClick={onRefreshWeylusSources}
            className="h-7 px-2 text-xs"
          >
            <Icon name="refresh" size={12} />
            <span>刷新来源</span>
          </Button>
          <Button
            kind={settings.gpuAdvancedOpen ? 'secondary' : 'quiet'}
            aria-expanded={settings.gpuAdvancedOpen}
            onClick={() => updateSettings({ gpuAdvancedOpen: !settings.gpuAdvancedOpen })}
            className="h-7 px-2 text-xs"
          >
            <span>高级</span>
          </Button>
        </>
      )}

      {protocol === 'airhand' && (
        <AirhandControls
          quality={airhandQuality}
          maxFps={airhandMaxFps}
          connected={state === 'connected'}
          update={onUpdateAirhandQuality}
          onRequestKeyframe={onRequestAirhandKeyframe}
        />
      )}

      {protocol === 'mjpeg' && (
        <>
          <SingleSelect
            label="模式"
            layout="inline"
            size="compact"
            value={settings.mode}
            options={[
              { value: 'auto', label: '自适应' },
              { value: 'manual', label: '手动' },
            ]}
            onValueChange={(mode) => updateSettings({ mode })}
          />
          <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
            <span>帧率</span>
            <Input
              type="number"
              min={1}
              max={240}
              value={fpsDraft}
              onChange={(e) => setFpsDraft(e.target.value)}
              onBlur={() => {
                const clamped = clampInt(fpsDraft, 1, 240, settings.fps);
                setFpsDraft(String(clamped));
                if (clamped !== settings.fps) updateSettings({ fps: clamped });
              }}
              className="h-7 w-16 px-2 text-xs tabular-nums"
            />
          </label>
          <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
            <span>画质</span>
            <Input
              type="number"
              min={20}
              max={95}
              value={qualityDraft}
              onChange={(e) => setQualityDraft(e.target.value)}
              onBlur={() => {
                const clamped = clampInt(qualityDraft, 20, 95, settings.quality);
                setQualityDraft(String(clamped));
                if (clamped !== settings.quality) updateSettings({ quality: clamped });
              }}
              className="h-7 w-16 px-2 text-xs tabular-nums"
            />
          </label>
          <fieldset
            disabled={settings.mode !== 'manual'}
            className={cn(
              'm-0 flex flex-wrap items-center gap-2.5 border-0 p-0',
              settings.mode !== 'manual' && 'opacity-45',
            )}
          >
            <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
              <span>最大宽</span>
              <Input
                type="number"
                min={0}
                max={15360}
                placeholder="0"
                value={maxWidthDraft}
                onChange={(e) => setMaxWidthDraft(e.target.value)}
                onBlur={() => {
                  const clamped = clampInt(maxWidthDraft, 0, 15360, settings.maxWidth);
                  setMaxWidthDraft(String(clamped));
                  if (clamped !== settings.maxWidth) updateSettings({ maxWidth: clamped });
                }}
                className="h-7 w-20 px-2 text-xs tabular-nums"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
              <span>最大高</span>
              <Input
                type="number"
                min={0}
                max={8640}
                placeholder="0"
                value={maxHeightDraft}
                onChange={(e) => setMaxHeightDraft(e.target.value)}
                onBlur={() => {
                  const clamped = clampInt(maxHeightDraft, 0, 8640, settings.maxHeight);
                  setMaxHeightDraft(String(clamped));
                  if (clamped !== settings.maxHeight) updateSettings({ maxHeight: clamped });
                }}
                className="h-7 w-20 px-2 text-xs tabular-nums"
              />
            </label>
          </fieldset>
        </>
      )}

      {/* Core control switches */}
      <InlineSwitch
        label="控制"
        checked={settings.control && (protocol !== 'mjpeg' || !meta?.viewOnly)}
        disabled={protocol === 'mjpeg' && Boolean(meta?.viewOnly)}
        onChange={onToggleControl}
      />

      {protocol !== 'airhand' && (
        <>
          <InlineSwitch
            label="显示光标"
            checked={settings.showCursor}
            onChange={(showCursor) => updateSettings({ showCursor })}
          />

          <InlineSwitch
            label="锁定指针"
            title="点击画布锁定指针，按 Esc 释放；远端光标跟随相对移动。"
            checked={settings.pointerLock}
            onChange={(pointerLock) =>
              updateSettings({
                pointerLock,
                ...(pointerLock ? { globalMouse: false } : {}),
              })
            }
          />

          <InlineSwitch
            label="整页鼠标"
            title="鼠标在页面任意位置移动都会驱动远端光标，不再限制在画布内。"
            checked={settings.globalMouse}
            onChange={(globalMouse) =>
              updateSettings({
                globalMouse,
                ...(globalMouse ? { pointerLock: false } : {}),
              })
            }
          />

          <InlineSwitch
            label="防休眠"
            title="远程协助期间阻止受管设备息屏或进入休眠"
            checked={sessionOpts.preventSleep}
            onChange={(preventSleep) => updateSessionOpts({ preventSleep })}
          />

          <InlineSwitch
            label="断开锁屏"
            title="远程会话断开后自动锁定受管设备桌面"
            checked={sessionOpts.lockOnDisconnect}
            onChange={(lockOnDisconnect) => updateSessionOpts({ lockOnDisconnect })}
          />
        </>
      )}

      <SingleSelect
        label="视图"
        layout="inline"
        size="compact"
        value={scaleMode}
        options={[
          { value: 'fit', label: '等比缩放' },
          { value: 'fill', label: '拉伸铺满' },
          { value: 'actual', label: '原始 1:1' },
        ]}
        onValueChange={(v) => onScaleModeChange(v as DesktopScaleMode)}
      />

      {protocol !== 'airhand' && (
        <>
          <SingleSelect
            label="剪贴板同步"
            layout="inline"
            size="compact"
            disabled={!clipCaps}
            value={settings.clipboardMode}
            options={[
              { value: 'off', label: '关闭' },
              { value: 'remote-to-local', label: '远程 → 本地' },
              { value: 'local-to-remote', label: '本地 → 远程' },
              { value: 'bidirectional', label: '双向' },
            ]}
            onValueChange={(clipboardMode) => updateSettings({ clipboardMode })}
          />

          {clipStatus && (
            <span className="max-w-56 truncate text-2xs text-muted-foreground" title={clipStatus}>
              {clipStatus}
            </span>
          )}
        </>
      )}

      {/* Special Key Combos */}
      <div className="flex flex-wrap items-center gap-1 border-l border-border-seam pl-3">
        <span className="mr-1 text-muted-foreground">组合键</span>
        {SPECIAL_KEYS.map((combo) => (
          <Button
            key={combo.label}
            kind="quiet"
            disabled={!controlling}
            onClick={() => onSendSpecialKeyCombo(combo)}
            className="h-7 px-2 font-mono text-2xs"
          >
            {combo.label}
          </Button>
        ))}
      </div>

      {/* GPU Advanced Options Row */}
      {protocol === 'weylus' && settings.gpuAdvancedOpen && (
        <div
          data-desktop-gpu-advanced=""
          className="flex w-full flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-border-seam pt-2"
        >
          <InlineSwitch
            label="视频"
            checked={settings.gpuEnableVideo}
            onChange={(gpuEnableVideo) => updateSettings({ gpuEnableVideo })}
          />
          <InlineSwitch
            label="低延迟"
            checked={settings.lowLatency}
            onChange={(lowLatency) => updateSettings({ lowLatency })}
          />
          <InlineSwitch
            label="拉伸"
            checked={settings.gpuStretch}
            onChange={(gpuStretch) => updateSettings({ gpuStretch })}
          />
          <InlineSwitch
            label="鼠标"
            checked={settings.gpuEnableMouse}
            onChange={(gpuEnableMouse) => updateSettings({ gpuEnableMouse })}
          />
          <InlineSwitch
            label="手写笔"
            checked={settings.gpuEnablePen}
            onChange={(gpuEnablePen) => updateSettings({ gpuEnablePen })}
          />
          <InlineSwitch
            label="触控"
            checked={settings.gpuEnableTouch}
            onChange={(gpuEnableTouch) => updateSettings({ gpuEnableTouch })}
          />

          <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
            <span>分辨率</span>
            <input
              type="range"
              aria-label="分辨率"
              min={0}
              max={4}
              step={0.05}
              value={settings.gpuScale}
              onChange={(e) =>
                updateSettings({ gpuScale: clampFloat(e.target.value, 0, 4, 1.5) })
              }
              onPointerUp={onSendWeylusConfig}
              onKeyUp={onSendWeylusConfig}
              className="w-24 accent-primary"
            />
            <output className="min-w-16 font-mono text-2xs text-foreground tabular-nums">
              {gpuScaleLabel}
            </output>
          </label>

          <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
            <span>帧率</span>
            <input
              type="range"
              aria-label="GPU 帧率"
              min={0}
              max={240}
              step={1}
              value={settings.gpuFrameRate}
              onChange={(e) =>
                updateSettings({ gpuFrameRate: clampInt(e.target.value, 0, 240, 60) })
              }
              onPointerUp={onSendWeylusConfig}
              onKeyUp={onSendWeylusConfig}
              className="w-24 accent-primary"
            />
            <output className="min-w-10 font-mono text-2xs text-foreground tabular-nums">
              {settings.gpuFrameRate}
            </output>
          </label>

          <SingleSelect
            label="鼠标输入"
            layout="inline"
            size="compact"
            value={settings.pointerBackend}
            options={weylusPointerOpts}
            onValueChange={(pointerBackend) => updateSettings({ pointerBackend })}
          />

          <SingleSelect
            label="键盘输入"
            layout="inline"
            size="compact"
            value={settings.keyboardBackend}
            options={weylusKeyboardOpts}
            onValueChange={(keyboardBackend) => updateSettings({ keyboardBackend })}
          />

          <label className="inline-flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
            <span>最小压感</span>
            <input
              type="range"
              aria-label="最小压感"
              min={0}
              max={1}
              step={0.01}
              value={settings.gpuMinPressure}
              onChange={(e) =>
                updateSettings({ gpuMinPressure: clampFloat(e.target.value, 0, 1, 0) })
              }
              className="w-24 accent-primary"
            />
            <output className="min-w-8 font-mono text-2xs text-foreground tabular-nums">
              {Math.round(settings.gpuMinPressure * 100)}%
            </output>
          </label>
        </div>
      )}
    </div>
  );
}
