import { Badge, Icon, cn } from '../../../components/ui';
import { hasDynamicWatermarkVars } from '../wallpaper-watermark';
import type { WallpaperPreset } from './wallpaper-helpers';

export interface WallpaperPresetsStripProps {
  presets: WallpaperPreset[];
  activePresetId: number | null;
  onResetPreset: () => void;
  onApplyPreset: (preset: WallpaperPreset) => void;
  onDeletePreset: (preset: WallpaperPreset) => void;
}

export function WallpaperPresetsStrip({
  presets,
  activePresetId,
  onResetPreset,
  onApplyPreset,
  onDeletePreset,
}: WallpaperPresetsStripProps) {
  if (presets.length === 0) return null;

  return (
    <div className="rounded-xl border border-border-seam bg-card px-4 py-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-foreground">
            壁纸预设 ({presets.length})
          </span>
          <span className="text-[11px] text-muted-foreground">
            点击一键载入壁纸、动态水印规则与适配模式
          </span>
        </div>
        {activePresetId && (
          <button
            type="button"
            onClick={onResetPreset}
            className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
          >
            新建预设模式
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {presets.map((p) => {
          const active = activePresetId === p.id;
          const hasDyn = Boolean(p.watermarkJson && hasDynamicWatermarkVars(p.watermarkJson));
          return (
            <div
              key={p.id}
              className={cn(
                'group flex items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors',
                active
                  ? 'border-primary bg-primary/10 text-foreground'
                  : 'border-border-seam bg-surface-recessed hover:border-foreground/25',
              )}
            >
              <button
                type="button"
                onClick={() => onApplyPreset(p)}
                className="flex cursor-pointer items-center gap-2 text-left"
              >
                <Icon
                  name="monitor"
                  size={14}
                  className={active ? 'text-primary' : 'text-muted-foreground'}
                />
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground">{p.name}</span>
                    {hasDyn && (
                      <Badge pill tone="info">
                        动态水印
                      </Badge>
                    )}
                  </div>
                  {p.description && (
                    <p className="text-[10px] text-muted-foreground">{p.description}</p>
                  )}
                </div>
              </button>
              <button
                type="button"
                onClick={() => onDeletePreset(p)}
                title="删除预设"
                className="ml-1 cursor-pointer rounded p-1 text-muted-foreground opacity-60 transition-opacity hover:bg-state-hover hover:text-destructive group-hover:opacity-100"
              >
                <Icon name="delete" size={12} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
