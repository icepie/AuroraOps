import { SingleSelect } from '../../../components/patterns';
import { Button, Icon } from '../../../components/ui';
import type { AirhandCanvasProps } from './AirhandDesktopStage';

type Quality = AirhandCanvasProps['quality'];

function fpsChoices(values: number[], current: number) {
  return [...new Set([...values, current])]
    .sort((a, b) => a - b)
    .map((value) => ({ value: String(value), label: `${value} FPS` }));
}

function formatBitrateLabel(kbps: number): string {
  if (kbps >= 1000) {
    const mbps = kbps / 1000;
    return `${Number.isInteger(mbps) ? mbps : mbps.toFixed(1)} Mbps`;
  }
  return `${kbps} kbps`;
}

function bitrateChoices(values: number[], current: number) {
  return [...new Set([...values, current])]
    .sort((a, b) => a - b)
    .map((value) => ({ value: String(value), label: formatBitrateLabel(value) }));
}

export function AirhandControls({
  quality,
  maxFps,
  connected = false,
  update,
  onRequestKeyframe,
}: {
  quality: Quality;
  maxFps: number;
  connected?: boolean;
  update: (patch: Partial<Quality>) => void;
  onRequestKeyframe?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3" role="group" aria-label="Airhand 画面设置">
      <SingleSelect
        label="帧率"
        layout="inline"
        size="compact"
        value={String(quality.fps)}
        options={fpsChoices([15, 30, 60, 120, maxFps].filter((fps) => fps <= maxFps), quality.fps)}
        onValueChange={(v) => update({ fps: Number(v) })}
      />
      <SingleSelect
        label="码率"
        layout="inline"
        size="compact"
        value={String(quality.bitrateKbps)}
        options={bitrateChoices([1500, 3000, 5000, 8000, 12000, 20000], quality.bitrateKbps)}
        onValueChange={(v) => update({ bitrateKbps: Number(v) })}
      />
      <label className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground select-none">
        <button
          type="button"
          role="switch"
          aria-checked={quality.adaptive}
          aria-label="自适应码率"
          data-state={quality.adaptive ? 'checked' : 'unchecked'}
          onClick={() => update({ adaptive: !quality.adaptive })}
          className="ao-switch shrink-0"
        >
          <span aria-hidden="true" className="ao-switch-thumb" />
        </button>
        <span className="text-foreground/90">自适应码率</span>
      </label>
      {onRequestKeyframe && (
        <Button
          kind="secondary"
          disabled={!connected}
          title="立即请求新的关键帧（花屏或卡顿时点击恢复）"
          onClick={onRequestKeyframe}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          <Icon name="refresh" size={12} />
          <span>刷新关键帧</span>
        </Button>
      )}
    </div>
  );
}
