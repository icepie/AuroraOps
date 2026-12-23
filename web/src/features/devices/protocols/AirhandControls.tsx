import { SingleSelect } from '../../../components/patterns';
import type { AirhandCanvasProps } from './AirhandDesktopStage';

type Quality = AirhandCanvasProps['quality'];

function choices(values: number[], current: number, suffix: string) {
  return [...new Set([...values, current])]
    .sort((a, b) => a - b)
    .map((value) => ({ value: String(value), label: value + suffix }));
}

export function AirhandControls({ quality, maxFps, update }: {
  quality: Quality;
  maxFps: number;
  update: (patch: Partial<Quality>) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3" role="group" aria-label="Airhand 画面设置">
      <SingleSelect label="帧率" layout="inline" size="compact"
        value={String(quality.fps)} options={choices([15, 30, 60, 120, maxFps].filter((fps) => fps <= maxFps), quality.fps, ' fps')}
        onValueChange={(v) => update({ fps: Number(v) })} />
      <SingleSelect label="目标码率" layout="inline" size="compact"
        value={String(quality.bitrateKbps)}
        options={choices([1500, 3000, 5000, 8000, 12000, 20000], quality.bitrateKbps, ' kbps')}
        onValueChange={(v) => update({ bitrateKbps: Number(v) })} />
      <SingleSelect label="带宽策略" layout="inline" size="compact"
        value={quality.adaptive ? 'adaptive' : 'fixed'}
        options={[{value: 'adaptive', label: '自适应'}, {value: 'fixed', label: '固定码率'}]}
        onValueChange={(v) => update({ adaptive: v === 'adaptive' })} />
    </div>
  );
}
