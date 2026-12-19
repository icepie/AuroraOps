import { useId } from 'react';
import { formatBytes, formatNumber, type ResourceSample } from './data';

type Metric = Exclude<keyof ResourceSample, 'sampleTime'>;
type Series = { metric: Metric; label: string; secondary?: boolean };
type Plot = { title: string; scope: string; format(value: number): string; series: Series[] };
type Point = { time: number; value: number };
const W = 360;
const H = 124;
const maxGap = 12_500;
const byteRate = (n: number) => formatBytes(n) + '/秒';
const timeLabel = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const isoDay = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const plots: Plot[] = [
  { title: 'CPU 使用率', scope: '服务进程；多核合计可能超过 100%。',
    format: (n) => formatNumber(n, '%'), series: [{ metric: 'cpuPercent', label: 'CPU' }] },
  { title: '进程内存', scope: '服务进程的常驻内存（RSS）。',
    format: formatBytes, series: [{ metric: 'memoryBytes', label: '内存' }] },
  { title: '磁盘已用空间', scope: '应用数据所在文件系统；包含其他程序占用。',
    format: formatBytes, series: [{ metric: 'diskUsedBytes', label: '已用' }] },
  { title: '网络速率', scope: '当前网络命名空间的平均接收 / 发送速率。',
    format: byteRate, series: [{ metric: 'receivedBytesPerSecond', label: '接收' }, { metric: 'sentBytesPerSecond', label: '发送', secondary: true }] },
];

export function sampleSegments(samples: ResourceSample[], metric: Metric): Point[][] {
  const groups: Point[][] = [];
  let points: Point[] = [];
  for (const sample of samples) {
    const time = Date.parse(sample.sampleTime);
    const value = sample[metric];
    const previous = points[points.length - 1];
    if (value === null || (previous && time - previous.time > maxGap)) {
      if (points.length) groups.push(points);
      points = [];
    }
    if (value !== null) points.push({ time, value });
  }
  if (points.length) groups.push(points);
  return groups;
}

function yLimit(peak: number) {
  if (peak <= 0) return 0;
  const step = 10 ** Math.floor(Math.log10(peak));
  const ceiling = Math.ceil(peak / step) * step;
  return Number.isFinite(ceiling) ? ceiling : peak;
}

function Chart({ plot, samples, start, end }: { plot: Plot; samples: ResourceSample[]; start: number; end: number }) {
  const id = useId();
  const tracks = plot.series.map((series) => ({ ...series, groups: sampleSegments(samples, series.metric) }));
  const peak = tracks.reduce((top, track) => Math.max(top, ...track.groups.flatMap((group) => group.map((point) => point.value))), 0);
  const hasPoints = tracks.some((track) => track.groups.length > 0);
  const limit = yLimit(peak);
  const x = (n: number) => 2 + (n - start) / Math.max(end - start, 1) * (W - 4);
  const y = (n: number) => H - 4 - (limit === 0 ? 0 : n / limit) * (H - 8);
  const last = samples[samples.length - 1];
  return <article className="monitor-card monitor-trend">
    <h3 id={id}>{plot.title}</h3>
    <p className="monitor-card-scope">{plot.scope}</p>
    {hasPoints ? <>
      <div className="monitor-chart">
        <div className="monitor-chart-y" aria-hidden="true"><span>{plot.format(limit)}</span>
          {limit !== 0 && <span>{plot.format(0)}</span>}</div>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-labelledby={id}>
          {[4, H / 2, H - 4].map((pos) => <path className="monitor-chart-guide" key={pos} d={`M 0 ${pos} H ${W}`} />)}
          {tracks.flatMap((track) => track.groups.map((group, i) => {
            const className = 'monitor-chart-series' + (track.secondary ? ' monitor-chart-series-alt' : '');
            return group.length === 1 ?
              <rect key={track.metric + i} className={className + ' monitor-chart-point'}
                x={x(group[0].time) - 1.4} y={y(group[0].value) - 1.4} width="2.8" height="2.8" /> :
              <polyline key={track.metric + i} className={className} fill="none"
                points={group.map((point) => `${x(point.time).toFixed(2)},${y(point.value).toFixed(2)}`).join(' ')} />;
          }))}
        </svg>
        <div className="monitor-chart-x"><time dateTime={new Date(start).toISOString()}>{timeLabel.format(start)}</time>
          <time dateTime={new Date(end).toISOString()}>{timeLabel.format(end)}</time></div>
      </div>
    </> : <p className="monitor-chart-empty">此时段无可用采样。</p>}
    <ul className="monitor-chart-legend" aria-label="最新采样">
      {tracks.map((track) => <li key={track.metric}><span aria-hidden="true"
        className={'monitor-trend-key' + (track.secondary ? ' monitor-trend-key-alt' : '')} />
        {track.label}：{last[track.metric] === null ? <span aria-label="不可用">—</span> : plot.format(last[track.metric]!)}
      </li>)}
    </ul>
  </article>;
}

export function ResourceTrends({ samples }: { samples: ResourceSample[] }) {
  const id = useId();
  const start = Date.parse(samples[0]?.sampleTime);
  const end = Date.parse(samples[samples.length - 1]?.sampleTime);
  return <section className="monitor-trends" aria-labelledby={id}>
    <h2 id={id}>资源趋势</h2>
    {samples.length < 2 || start >= end ? <p className="monitor-hint">需要至少两次真实采样。服务刚启动时，请稍候再刷新。</p> : <>
      <p className="monitor-hint">按本地时间显示 · {isoDay.format(start)} 至 {isoDay.format(end)} · 缺失采样不连线。</p>
      <div className="monitor-panels monitor-trend-panels">
        {plots.map((plot) => <Chart key={plot.title} plot={plot} samples={samples} start={start} end={end} />)}
      </div>
    </>}
  </section>;
}
