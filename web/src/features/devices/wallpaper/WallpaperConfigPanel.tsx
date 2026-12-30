import type { RefObject } from 'react';
import {
  Badge,
  Button,
  Feedback,
  Icon,
  Input,
  SegmentedControl,
  appToast,
  cn,
} from '../../../components/ui';
import {
  WATERMARK_VARIABLES,
  hasDynamicWatermarkVars,
  type WallpaperWatermarkConfig,
  type WatermarkMode,
} from '../wallpaper-watermark';
import {
  WATERMARK_ANCHORS,
  WATERMARK_COLORS,
  type WallpaperPreset,
} from './wallpaper-helpers';

export interface WallpaperConfigPanelProps {
  presets: WallpaperPreset[];
  presetsError: boolean;
  onRetryPresets: () => void;
  activePresetId: number | null;
  onResetPreset: () => void;
  onApplyPreset: (preset: WallpaperPreset) => void;
  onDeletePreset: (preset: WallpaperPreset) => void;
  wm: WallpaperWatermarkConfig;
  onChangeWatermark: (patch: Partial<WallpaperWatermarkConfig>) => void;
  watermarkActive: boolean;
  logoPreview: string;
  brandLogoUrl: string;
  logoInputRef: RefObject<HTMLInputElement | null>;
  previewWatermarkText: string;
  compositing: boolean;
  onDownloadWatermarkedPreview: () => void;
}

export function WallpaperConfigPanel({
  presets,
  presetsError,
  onRetryPresets,
  activePresetId,
  onResetPreset,
  onApplyPreset,
  onDeletePreset,
  wm,
  onChangeWatermark,
  watermarkActive,
  logoPreview,
  brandLogoUrl,
  logoInputRef,
  previewWatermarkText,
  compositing,
  onDownloadWatermarkedPreview,
}: WallpaperConfigPanelProps) {
  return (
    <div className="space-y-4">
      {/* Presets Section */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <h3 className="text-xs font-semibold text-foreground">壁纸预设</h3>
            {presets.length > 0 && (
              <span className="rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {presets.length}
              </span>
            )}
          </div>
          {activePresetId && (
            <button
              type="button"
              onClick={onResetPreset}
              className="cursor-pointer text-[11px] text-primary hover:underline"
            >
              另存为新预设
            </button>
          )}
        </div>

        {presetsError && (
          <Feedback tone="destructive" title="预设加载失败" retry={onRetryPresets} />
        )}

        {presets.length === 0 && !presetsError ? (
          <p className="rounded-lg border border-dashed border-border-seam px-3 py-2.5 text-[11px] text-muted-foreground">
            暂无已保存预设。配置好图片与水印后，点击底部「存为预设」可随时一键复用。
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {presets.map((p) => {
              const active = activePresetId === p.id;
              const hasDyn = Boolean(p.watermarkJson && hasDynamicWatermarkVars(p.watermarkJson));
              return (
                <div
                  key={p.id}
                  className={cn(
                    'group flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors',
                    active
                      ? 'border-primary bg-primary/10 text-foreground'
                      : 'border-border-seam bg-surface-recessed hover:border-foreground/25',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onApplyPreset(p)}
                    className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left"
                    title={p.description || p.name}
                  >
                    <Icon
                      name="monitor"
                      size={13}
                      className={cn('shrink-0', active ? 'text-primary' : 'text-muted-foreground')}
                    />
                    <span className="truncate font-medium text-foreground">{p.name}</span>
                    {hasDyn && (
                      <Badge pill tone="info" className="shrink-0">
                        动态
                      </Badge>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeletePreset(p)}
                    title="删除预设"
                    aria-label={`删除预设 ${p.name}`}
                    className="cursor-pointer rounded p-0.5 text-muted-foreground opacity-60 transition-opacity hover:bg-state-hover hover:text-destructive group-hover:opacity-100"
                  >
                    <Icon name="delete" size={11} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Watermark Studio Section */}
      <section className="space-y-3 border-t border-border-seam pt-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-foreground">水印配置</h3>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {watermarkActive && wm.layout === 'single'
                ? '左侧画布支持自由拖拽、四角缩放与旋转吸附'
                : '支持动态设备名、IP、部门与品牌 Logo'}
            </p>
          </div>
          {watermarkActive && (
            <Button
              kind="secondary"
              className="h-7 px-2 text-[11px]"
              disabled={compositing}
              onClick={onDownloadWatermarkedPreview}
            >
              <Icon name="download" size={12} />
              <span>{compositing ? '合成中…' : '导出预览图'}</span>
            </Button>
          )}
        </div>

        <SegmentedControl<WatermarkMode>
          ariaLabel="水印类型"
          className="w-full"
          value={wm.mode}
          onChange={(mode) => onChangeWatermark({ mode })}
          options={[
            { value: 'off', label: '关闭' },
            { value: 'text', label: '文字' },
            { value: 'logo', label: 'Logo' },
            { value: 'both', label: '文字+Logo' },
          ]}
        />

        {wm.mode !== 'off' && (
          <div className="space-y-3 rounded-xl border border-border-seam bg-surface-recessed p-3">
            {/* Layout + Quick Anchors */}
            <div className="space-y-2">
              <SegmentedControl
                ariaLabel="水印排布"
                className="w-full"
                value={wm.layout}
                onChange={(layout) =>
                  onChangeWatermark({
                    layout: layout as 'single' | 'tile',
                    angle:
                      layout === 'tile' && wm.angle === 0
                        ? -24
                        : layout === 'single' && wm.angle === -24
                          ? 0
                          : wm.angle,
                  })
                }
                options={[
                  { value: 'single', label: '单点自由画布' },
                  { value: 'tile', label: '全屏斜纹平铺' },
                ]}
              />

              {wm.layout === 'single' && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="mr-0.5 text-[11px] text-muted-foreground">快速定位：</span>
                  {WATERMARK_ANCHORS.map((a) => (
                    <button
                      key={a.label}
                      type="button"
                      onClick={() => onChangeWatermark({ xPct: a.xPct, yPct: a.yPct })}
                      className="cursor-pointer rounded-md border border-border-seam bg-card px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
                    >
                      {a.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Text Controls */}
            {(wm.mode === 'text' || wm.mode === 'both') && (
              <div className="space-y-2 border-t border-border-seam pt-2.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-[11px] font-medium text-foreground">
                      水印文字规则
                    </label>
                    {hasDynamicWatermarkVars(wm.text) && (
                      <span className="truncate text-[10px] text-primary" title={previewWatermarkText}>
                        示例：{previewWatermarkText}
                      </span>
                    )}
                  </div>
                  <Input
                    value={wm.text}
                    onChange={(e) => onChangeWatermark({ text: e.target.value })}
                    placeholder="例如：{deviceName} · 内部专用"
                    className="h-8 text-xs"
                  />
                </div>

                {/* Clickable variable chips */}
                <div className="flex flex-wrap items-center gap-1">
                  {WATERMARK_VARIABLES.map((v) => (
                    <button
                      key={v.token}
                      type="button"
                      onClick={() =>
                        onChangeWatermark({
                          text: wm.text ? `${wm.text}${v.token}` : `${v.token} · 内部专用`,
                        })
                      }
                      className="cursor-pointer rounded-md border border-border-seam bg-card px-1.5 py-0.5 text-[10.5px] text-foreground transition-colors hover:border-primary/50 hover:text-primary"
                    >
                      + {v.label}
                    </button>
                  ))}
                </div>

                {/* Color Picker */}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="text-[11px] text-muted-foreground">文字颜色</span>
                  <div className="flex items-center gap-1.5">
                    {WATERMARK_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => onChangeWatermark({ color: c })}
                        style={{ backgroundColor: c }}
                        className={cn(
                          'size-5 cursor-pointer rounded-full border transition-transform',
                          wm.color.toLowerCase() === c
                            ? 'scale-110 border-primary ring-2 ring-primary/40'
                            : 'border-border-seam',
                        )}
                        aria-label={`选择颜色 ${c}`}
                      />
                    ))}
                    <input
                      type="color"
                      value={wm.color}
                      onChange={(e) => onChangeWatermark({ color: e.target.value })}
                      className="h-6 w-7 cursor-pointer rounded border border-border-seam bg-transparent p-0"
                      title="自定义颜色"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Logo Controls */}
            {(wm.mode === 'logo' || wm.mode === 'both') && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-seam bg-card px-2.5 py-2">
                <div className="flex items-center gap-2">
                  <div className="flex size-8 items-center justify-center overflow-hidden rounded-md border border-border-seam bg-surface-recessed">
                    {logoPreview ? (
                      <img src={logoPreview} alt="Logo" className="max-h-6 max-w-6 object-contain" />
                    ) : (
                      <Icon name="shield" size={14} className="text-muted-foreground" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground">Logo 水印</p>
                    <p className="text-[10.5px] text-muted-foreground">透明 PNG / SVG</p>
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  <input
                    ref={logoInputRef}
                    type="file"
                    accept=".png,.svg,.webp,.jpg,.jpeg,image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.currentTarget.files?.[0];
                      e.currentTarget.value = '';
                      if (!file) return;
                      if (file.size > 4 * 1024 * 1024) {
                        appToast.error('请选择 4 MiB 以内的标志图片');
                        return;
                      }
                      const localUrl = URL.createObjectURL(file);
                      onChangeWatermark({ logoUrl: localUrl, logoServerFilePath: '' });
                    }}
                  />
                  <Button
                    kind="secondary"
                    className="h-7 px-2 text-[11px]"
                    onClick={() => logoInputRef.current?.click()}
                  >
                    上传
                  </Button>
                  <Button
                    kind="quiet"
                    className="h-7 px-2 text-[11px]"
                    onClick={() =>
                      onChangeWatermark({ logoUrl: brandLogoUrl, logoServerFilePath: '' })
                    }
                  >
                    品牌 Logo
                  </Button>
                </div>
              </div>
            )}

            {/* Fine-tune Sliders */}
            <div className="grid grid-cols-2 gap-x-3 gap-y-2.5 border-t border-border-seam pt-2.5">
              <label className="space-y-1 text-[11px] text-muted-foreground">
                <div className="flex justify-between">
                  <span>透明度</span>
                  <span className="font-mono text-foreground">{Math.round(wm.opacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={wm.opacity}
                  onChange={(e) => onChangeWatermark({ opacity: Number(e.target.value) })}
                  className="w-full accent-primary"
                />
              </label>

              <label className="space-y-1 text-[11px] text-muted-foreground">
                <div className="flex justify-between">
                  <span>旋转角度</span>
                  <span className="font-mono text-foreground">{wm.angle}°</span>
                </div>
                <input
                  type="range"
                  min={-45}
                  max={45}
                  step={1}
                  value={wm.angle}
                  onChange={(e) => onChangeWatermark({ angle: Number(e.target.value) })}
                  className="w-full accent-primary"
                />
              </label>

              {(wm.mode === 'text' || wm.mode === 'both') && (
                <label className="space-y-1 text-[11px] text-muted-foreground">
                  <div className="flex justify-between">
                    <span>字号大小</span>
                    <span className="font-mono text-foreground">{wm.fontSizePct.toFixed(1)}%</span>
                  </div>
                  <input
                    type="range"
                    min={1.5}
                    max={8}
                    step={0.2}
                    value={wm.fontSizePct}
                    onChange={(e) => onChangeWatermark({ fontSizePct: Number(e.target.value) })}
                    className="w-full accent-primary"
                  />
                </label>
              )}

              {(wm.mode === 'logo' || wm.mode === 'both') && (
                <label className="space-y-1 text-[11px] text-muted-foreground">
                  <div className="flex justify-between">
                    <span>Logo 尺寸</span>
                    <span className="font-mono text-foreground">{wm.logoScalePct}%</span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={30}
                    step={1}
                    value={wm.logoScalePct}
                    onChange={(e) => onChangeWatermark({ logoScalePct: Number(e.target.value) })}
                    className="w-full accent-primary"
                  />
                </label>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
