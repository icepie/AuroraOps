import { useId, useMemo, useState } from 'react';
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Tabs,
  TabsList,
  TabsTrigger,
} from '../../components/ui';
import {
  ChartContainer,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '../../components/bb/chart';
import { formatByteRate, formatBytes, formatNumber, type ResourceSample, type ServiceMetrics } from './data';

type Metric = Exclude<keyof ResourceSample, 'sampleTime'>;
type Point = { time: number; value: number };

const maxGap = 12_500;
// Reserve room for the highest centered tick. A nonbreaking separator keeps
// byte amounts and their units on one SVG text row, even at narrow widths.
const yTickTopInset = 14;
export function formatResourceAxisBytes(value: number, kind: 'bytes' | 'rate') {
  return (kind === 'rate' ? formatByteRate(value) : formatBytes(value)).replace(/ (?=[A-Z])/u, '\u202f');
}

const timeLabel = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const fullTimeLabel = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Preserve gap-splitting semantics for tests and time-series utilities. */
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

type ChartRow = {
  time: number;
  label: string;
  fullLabel: string;
  rx: number | null;
  tx: number | null;
  cpu: number | null;
  memPct: number | null;
  rss: number | null;
  disk: number | null;
  loadRatio: number | null;
};

/** Insert explicit null-gap rows when sampling pauses exceed maxGap so lines never bridge missing periods. */
function buildSeriesRows(samples: ResourceSample[]): ChartRow[] {
  const rows: ChartRow[] = [];
  for (let i = 0; i < samples.length; i++) {
    const cur = samples[i];
    const t = Date.parse(cur.sampleTime);
    if (!Number.isFinite(t)) continue;
    const prev = rows[rows.length - 1];
    if (prev && t - prev.time > maxGap) {
      const mid = Math.floor((prev.time + t) / 2);
      rows.push({
        time: mid,
        label: timeLabel.format(mid),
        fullLabel: fullTimeLabel.format(mid),
        rx: null,
        tx: null,
        cpu: null,
        memPct: null,
        rss: null,
        disk: null,
        loadRatio: null,
      });
    }
    rows.push({
      time: t,
      label: timeLabel.format(t),
      fullLabel: fullTimeLabel.format(t),
      rx: cur.receivedBytesPerSecond,
      tx: cur.sentBytesPerSecond,
      cpu: cur.systemCpuPercent ?? cur.cpuPercent,
      memPct: cur.memoryUsedPercent,
      rss: cur.memoryBytes,
      disk: cur.diskUsedBytes,
      loadRatio: cur.loadRatio,
    });
  }
  return rows;
}

const loadSparkConfig: ChartConfig = {
  loadRatio: { label: '负载比率', color: 'var(--chart-2)' },
};

export function LoadSparkline({ samples }: { samples: ResourceSample[] }) {
  const gradId = useId().replace(/:/g, '');
  const data = useMemo(() => buildSeriesRows(samples.slice(-24)), [samples]);
  const hasPoints = data.some((d) => d.loadRatio !== null);

  if (!hasPoints) {
    return (
      <div className="flex h-11 items-center text-xs text-subtle-foreground">
        等待连续采样…
      </div>
    );
  }

  return (
    <ChartContainer config={loadSparkConfig} className="h-11 w-full">
      <AreaChart data={data} margin={{ top: 2, right: 2, left: 2, bottom: 0 }}>
        <defs>
          <linearGradient id={`loadGrad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-2)" stopOpacity={0.38} />
            <stop offset="100%" stopColor="var(--chart-2)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <ChartTooltip
          cursor={{ stroke: 'var(--border)', strokeDasharray: '2 2' }}
          content={
            <ChartTooltipContent
              indicator="dot"
              labelFormatter={(_, ..._rest) => ''}
              hideLabel
              valueFormatter={(v) => (typeof v === 'number' ? `${v.toFixed(1)}%` : '—')}
            />
          }
        />
        <Area
          type="monotone"
          dataKey="loadRatio"
          stroke="var(--chart-2)"
          strokeWidth={1.75}
          fill={`url(#loadGrad-${gradId})`}
          isAnimationActive={false}
          connectNulls={false}
          dot={false}
        />
      </AreaChart>
    </ChartContainer>
  );
}

const networkChartConfig: ChartConfig = {
  tx: { label: '上行速率', color: 'var(--chart-1)' },
  rx: { label: '下行速率', color: 'var(--chart-2)' },
};

export function NetworkTrafficCard({ metrics }: { metrics: ServiceMetrics }) {
  const gradId = useId().replace(/:/g, '');
  const rows = useMemo(() => buildSeriesRows(metrics.history), [metrics.history]);
  const latestSample = metrics.history[metrics.history.length - 1];
  const txRate = metrics.system.sendRateBps ?? latestSample?.sentBytesPerSecond ?? null;
  const rxRate = metrics.system.receiveRateBps ?? latestSample?.receivedBytesPerSecond ?? null;
  const hasTrafficSeries = rows.some((r) => r.rx !== null || r.tx !== null);

  const start = metrics.history[0]?.sampleTime ? Date.parse(metrics.history[0].sampleTime) : null;
  const end = latestSample?.sampleTime ? Date.parse(latestSample.sampleTime) : null;

  return (
    <Card>
      <CardHeader className="border-b border-border-seam">
        <div>
          <CardTitle>实时网络流量</CardTitle>
          <CardDescription>
            {start && end && end > start
              ? `${fullTimeLabel.format(start)} — ${fullTimeLabel.format(end)} · 当前网络命名空间`
              : '当前网络命名空间聚合流量（每 5 秒采样）'}
          </CardDescription>
        </div>
        <CardAction>
          <span className="rounded-md bg-surface-recessed px-2 py-0.5 text-[11px] text-muted-foreground">
            最近 20 分钟
          </span>
        </CardAction>
      </CardHeader>

      <div className="grid grid-cols-2 divide-x divide-y divide-border-seam border-b border-border-seam sm:grid-cols-4 sm:divide-y-0">
        <div className="px-4 py-3">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="size-2 rounded-full" style={{ backgroundColor: 'var(--chart-1)' }} />
            <span>上行速率</span>
          </div>
          <div className="mt-1 text-lg font-semibold tracking-tight text-foreground tabular-nums">
            {txRate === null ? <span aria-label="不可用">—</span> : formatByteRate(txRate)}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="size-2 rounded-full" style={{ backgroundColor: 'var(--chart-2)' }} />
            <span>下行速率</span>
          </div>
          <div className="mt-1 text-lg font-semibold tracking-tight text-foreground tabular-nums">
            {rxRate === null ? <span aria-label="不可用">—</span> : formatByteRate(rxRate)}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-muted-foreground">总发送</div>
          <div className="mt-1 text-lg font-semibold tracking-tight text-foreground tabular-nums">
            {metrics.network.sentBytes === null ? (
              <span aria-label="不可用">—</span>
            ) : (
              formatBytes(metrics.network.sentBytes)
            )}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-muted-foreground">总接收</div>
          <div className="mt-1 text-lg font-semibold tracking-tight text-foreground tabular-nums">
            {metrics.network.receivedBytes === null ? (
              <span aria-label="不可用">—</span>
            ) : (
              formatBytes(metrics.network.receivedBytes)
            )}
          </div>
        </div>
      </div>

      <CardContent className="pt-4">
        {rows.length < 2 || !hasTrafficSeries ? (
          <div className="flex h-56 items-center justify-center rounded-md border border-dashed border-border-seam text-xs text-muted-foreground">
            需要至少两次连续采样以绘制流量趋势，服务刚启动时请稍候约 5 秒。
          </div>
        ) : (
          <ChartContainer config={networkChartConfig} className="h-60 w-full">
            <AreaChart data={rows} margin={{ top: yTickTopInset, right: 12, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id={`netTx-${gradId}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.28} />
                  <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.01} />
                </linearGradient>
                <linearGradient id={`netRx-${gradId}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--chart-2)" stopOpacity={0.28} />
                  <stop offset="100%" stopColor="var(--chart-2)" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={36}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                width={80}
                tickFormatter={(v) => formatResourceAxisBytes(typeof v === 'number' ? v : 0, 'rate')}
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    indicator="dot"
                    valueFormatter={(v) => (typeof v === 'number' ? formatByteRate(v) : '—')}
                  />
                }
              />
              <Area
                type="monotone"
                dataKey="tx"
                name="上行速率"
                stroke="var(--chart-1)"
                strokeWidth={2}
                fill={`url(#netTx-${gradId})`}
                isAnimationActive={false}
                connectNulls={false}
                dot={false}
              />
              <Area
                type="monotone"
                dataKey="rx"
                name="下行速率"
                stroke="var(--chart-2)"
                strokeWidth={2}
                fill={`url(#netRx-${gradId})`}
                isAnimationActive={false}
                connectNulls={false}
                dot={false}
              />
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}

const computeChartConfig: ChartConfig = {
  cpu: { label: 'CPU 使用率', color: 'var(--chart-1)' },
  memPct: { label: '内存使用率', color: 'var(--chart-3)' },
};

const footprintChartConfig: ChartConfig = {
  rss: { label: '进程内存 (RSS)', color: 'var(--chart-4)' },
  disk: { label: '文件系统已用', color: 'var(--chart-2)' },
};

export function ResourceTrends({ samples }: { samples: ResourceSample[] }) {
  const gradId = useId().replace(/:/g, '');
  const [footprintTab, setFootprintTab] = useState<'rss' | 'disk'>('rss');
  const rows = useMemo(() => buildSeriesRows(samples), [samples]);
  const last = samples[samples.length - 1];
  const hasCompute = rows.some((r) => r.cpu !== null || r.memPct !== null);
  const hasFootprint = rows.some((r) => (footprintTab === 'rss' ? r.rss !== null : r.disk !== null));

  const start = samples[0]?.sampleTime ? Date.parse(samples[0].sampleTime) : NaN;
  const end = last?.sampleTime ? Date.parse(last.sampleTime) : NaN;

  if (samples.length < 2 || !Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    return (
      <Card>
        <CardHeader>
          <div>
            <CardTitle>资源趋势</CardTitle>
            <CardDescription>需要至少两次真实采样。服务刚启动时，请稍候约 5 秒自动更新。</CardDescription>
          </div>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader className="border-b border-border-seam">
          <div>
            <CardTitle>CPU 与内存趋势</CardTitle>
            <CardDescription>按本地时间展示使用率变化（缺失采样自动断开）</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          {hasCompute ? (
            <>
              <ChartContainer config={computeChartConfig} className="h-52 w-full">
                <AreaChart data={rows} margin={{ top: yTickTopInset, right: 10, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id={`cpuGrad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.25} />
                      <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.01} />
                    </linearGradient>
                    <linearGradient id={`memGrad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-3)" stopOpacity={0.22} />
                      <stop offset="100%" stopColor="var(--chart-3)" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={36} />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    width={46}
                    domain={[0, 'auto']}
                    tickFormatter={(v) => `${v}%`}
                  />
                  <ChartTooltip
                    content={
                      <ChartTooltipContent
                        valueFormatter={(v) => (typeof v === 'number' ? `${v.toFixed(2)}%` : '—')}
                      />
                    }
                  />
                  <Area
                    type="monotone"
                    dataKey="cpu"
                    name="CPU 使用率"
                    stroke="var(--chart-1)"
                    strokeWidth={2}
                    fill={`url(#cpuGrad-${gradId})`}
                    isAnimationActive={false}
                    connectNulls={false}
                    dot={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="memPct"
                    name="内存使用率"
                    stroke="var(--chart-3)"
                    strokeWidth={2}
                    fill={`url(#memGrad-${gradId})`}
                    isAnimationActive={false}
                    connectNulls={false}
                    dot={false}
                  />
                </AreaChart>
              </ChartContainer>
              <ChartLegendContent
                className="mt-3"
                items={[
                  {
                    key: 'cpu',
                    label: 'CPU',
                    color: 'var(--chart-1)',
                    value: formatNumber(last.systemCpuPercent ?? last.cpuPercent, '%'),
                  },
                  {
                    key: 'memPct',
                    label: '内存',
                    color: 'var(--chart-3)',
                    value: formatNumber(last.memoryUsedPercent, '%'),
                  },
                ]}
              />
            </>
          ) : (
            <div className="flex h-52 items-center justify-center text-xs text-muted-foreground">
              此时段无可用采样。
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="border-b border-border-seam">
          <div>
            <CardTitle>进程内存与磁盘占用</CardTitle>
            <CardDescription>
              {footprintTab === 'rss' ? '服务进程常驻内存（RSS）走势' : '应用数据所在文件系统已用空间'}
            </CardDescription>
          </div>
          <CardAction>
            <Tabs value={footprintTab} onValueChange={(v) => setFootprintTab(v as 'rss' | 'disk')}>
              <TabsList>
                <TabsTrigger value="rss">进程内存</TabsTrigger>
                <TabsTrigger value="disk">磁盘已用</TabsTrigger>
              </TabsList>
            </Tabs>
          </CardAction>
        </CardHeader>
        <CardContent className="pt-4">
          {hasFootprint ? (
            <>
              <ChartContainer config={footprintChartConfig} className="h-52 w-full">
                <AreaChart data={rows} margin={{ top: yTickTopInset, right: 10, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id={`fpGrad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor={footprintTab === 'rss' ? 'var(--chart-4)' : 'var(--chart-2)'}
                        stopOpacity={0.26}
                      />
                      <stop
                        offset="100%"
                        stopColor={footprintTab === 'rss' ? 'var(--chart-4)' : 'var(--chart-2)'}
                        stopOpacity={0.01}
                      />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={36} />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    width={76}
                    tickFormatter={(v) => formatResourceAxisBytes(typeof v === 'number' ? v : 0, 'bytes')}
                  />
                  <ChartTooltip
                    content={
                      <ChartTooltipContent
                        valueFormatter={(v) => (typeof v === 'number' ? formatBytes(v) : '—')}
                      />
                    }
                  />
                  <Area
                    type="monotone"
                    dataKey={footprintTab}
                    name={footprintTab === 'rss' ? '进程内存 (RSS)' : '文件系统已用'}
                    stroke={footprintTab === 'rss' ? 'var(--chart-4)' : 'var(--chart-2)'}
                    strokeWidth={2}
                    fill={`url(#fpGrad-${gradId})`}
                    isAnimationActive={false}
                    connectNulls={false}
                    dot={false}
                  />
                </AreaChart>
              </ChartContainer>
              <ChartLegendContent
                className="mt-3"
                items={[
                  footprintTab === 'rss'
                    ? {
                        key: 'rss',
                        label: '当前 RSS',
                        color: 'var(--chart-4)',
                        value: formatBytes(last.memoryBytes),
                      }
                    : {
                        key: 'disk',
                        label: '当前已用',
                        color: 'var(--chart-2)',
                        value: formatBytes(last.diskUsedBytes),
                      },
                ]}
              />
            </>
          ) : (
            <div className="flex h-52 items-center justify-center text-xs text-muted-foreground">
              此时段无可用采样。
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
