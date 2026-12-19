/* Adapted from get-bb/bb packages/shared-ui/src/components/ui/chart.tsx (MIT).
 * Provides theme-aware Recharts container, tooltip, and legend primitives. */
import * as React from 'react';
import * as RechartsPrimitive from 'recharts';
import { cn } from './utils';

const THEMES = { light: '', dark: ':root[data-theme="dark"]' } as const;

export type ChartConfig = {
  [k in string]: {
    label?: React.ReactNode;
    icon?: React.ComponentType;
  } & (
    | { color?: string; theme?: never }
    | { color?: never; theme: Record<keyof typeof THEMES, string> }
  );
};

interface ChartContextProps {
  config: ChartConfig;
}

const ChartContext = React.createContext<ChartContextProps | null>(null);

export function useChart() {
  const context = React.useContext(ChartContext);
  if (!context) {
    throw new Error('useChart must be used within a <ChartContainer />');
  }
  return context;
}

export const ChartContainer = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<'div'> & {
    config: ChartConfig;
    children: React.ComponentProps<typeof RechartsPrimitive.ResponsiveContainer>['children'];
  }
>(({ id, className, children, config, ...props }, ref) => {
  const uniqueId = React.useId();
  const chartId = `chart-${id || uniqueId.replace(/:/g, '')}`;

  return (
    <ChartContext.Provider value={{ config }}>
      <div
        data-chart={chartId}
        ref={ref}
        className={cn(
          'flex min-w-0 justify-center text-xs [&_.recharts-cartesian-axis-tick_text]:fill-[var(--subtle-foreground)] [&_.recharts-cartesian-grid_line]:stroke-[var(--border-seam)] [&_.recharts-curve.recharts-tooltip-cursor]:stroke-[var(--border)] [&_.recharts-dot[stroke="#fff"]]:stroke-transparent [&_.recharts-layer]:outline-none [&_.recharts-surface]:outline-none',
          className,
        )}
        {...props}
      >
        <ChartStyle id={chartId} config={config} />
        <RechartsPrimitive.ResponsiveContainer width="100%" height="100%" minWidth={0}>
          {children}
        </RechartsPrimitive.ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  );
});
ChartContainer.displayName = 'ChartContainer';

function ChartStyle({ id, config }: { id: string; config: ChartConfig }) {
  const colorConfig = Object.entries(config).filter(([, cfg]) => cfg.theme || cfg.color);
  if (!colorConfig.length) return null;

  return (
    <style
      dangerouslySetInnerHTML={{
        __html: Object.entries(THEMES)
          .map(
            ([theme, prefix]) => `
${prefix} [data-chart=${id}] {
${colorConfig
  .map(([key, itemConfig]) => {
    const color =
      itemConfig.theme?.[theme as keyof typeof itemConfig.theme] || itemConfig.color;
    return color ? `  --color-${key}: ${color};` : null;
  })
  .filter(Boolean)
  .join('\n')}
}`,
          )
          .join('\n'),
      }}
    />
  );
}

export const ChartTooltip = RechartsPrimitive.Tooltip;

interface TooltipPayloadItem {
  name?: string | number;
  dataKey?: string | number;
  value?: number | string | null;
  color?: string;
  payload?: Record<string, unknown>;
  type?: string;
}

export interface ChartTooltipContentProps extends React.HTMLAttributes<HTMLDivElement> {
  active?: boolean;
  payload?: TooltipPayloadItem[];
  label?: string | number;
  hideLabel?: boolean;
  hideIndicator?: boolean;
  indicator?: 'line' | 'dot' | 'dashed';
  labelFormatter?: (label: string | number | undefined) => React.ReactNode;
  valueFormatter?: (value: number | string | null | undefined, key: string) => React.ReactNode;
}

export const ChartTooltipContent = React.forwardRef<HTMLDivElement, ChartTooltipContentProps>(
  (
    {
      active,
      payload,
      className,
      indicator = 'dot',
      hideLabel = false,
      hideIndicator = false,
      label,
      labelFormatter,
      valueFormatter,
      ...props
    },
    ref,
  ) => {
    const { config } = useChart();
    if (!active || !payload?.length) return null;

    const visibleItems = payload.filter((item) => item.type !== 'none');
    if (!visibleItems.length) return null;

    return (
      <div
        ref={ref}
        className={cn(
          'grid min-w-36 items-start gap-1.5 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-[var(--bb-shadow-overlay)]',
          className,
        )}
        {...props}
      >
        {!hideLabel && label !== undefined && (
          <div className="border-b border-border-seam pb-1 text-[11px] font-medium text-muted-foreground tabular-nums">
            {labelFormatter ? labelFormatter(label) : label}
          </div>
        )}
        <div className="grid gap-1">
          {visibleItems.map((item, idx) => {
            const key = String(item.dataKey ?? item.name ?? idx);
            const itemConfig = config[key];
            const indicatorColor = item.color || (itemConfig && 'color' in itemConfig ? itemConfig.color : undefined) || 'var(--chart-1)';
            return (
              <div key={key} className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  {!hideIndicator && (
                    <span
                      className={cn(
                        'shrink-0',
                        indicator === 'dot' && 'size-2 rounded-full',
                        indicator === 'line' && 'h-2.5 w-0.5 rounded-full',
                        indicator === 'dashed' && 'h-0 w-2.5 border-t-2 border-dashed',
                      )}
                      style={
                        indicator === 'dashed'
                          ? { borderColor: indicatorColor }
                          : { backgroundColor: indicatorColor }
                      }
                    />
                  )}
                  <span>{itemConfig?.label ?? item.name ?? key}</span>
                </div>
                <span className="font-mono text-[11px] font-medium text-foreground tabular-nums">
                  {valueFormatter
                    ? valueFormatter(item.value, key)
                    : item.value === null || item.value === undefined
                      ? '—'
                      : typeof item.value === 'number'
                        ? item.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
                        : item.value}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  },
);
ChartTooltipContent.displayName = 'ChartTooltipContent';

export const ChartLegend = RechartsPrimitive.Legend;

export function ChartLegendContent({
  items,
  className,
}: {
  items: { key: string; label?: React.ReactNode; value?: React.ReactNode; color?: string }[];
  className?: string;
}) {
  const ctx = React.useContext(ChartContext);
  const config = ctx?.config ?? {};
  return (
    <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground', className)}>
      {items.map((item) => {
        const cfg = config[item.key];
        const color = item.color || (cfg && 'color' in cfg ? cfg.color : undefined) || `var(--color-${item.key})`;
        return (
          <div key={item.key} className="inline-flex items-center gap-1.5 tabular-nums">
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
            <span>{item.label ?? cfg?.label ?? item.key}</span>
            {item.value !== undefined && (
              <span className="font-medium text-foreground">{item.value}</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
