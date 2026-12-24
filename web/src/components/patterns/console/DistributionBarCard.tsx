import type { ReactNode } from 'react';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle, cn } from '../../ui';

export interface DistributionSegment {
  key: string;
  label: string;
  count: number;
  pct: number;
  subtext: string;
  colorClass: string;
}

export interface DistributionBarCardProps {
  title: string;
  description?: string;
  rightMeta?: ReactNode;
  segments: DistributionSegment[];
  footerLeft?: ReactNode;
  footerRight?: ReactNode;
  className?: string;
}

/**
 * Stitch v2 flush segmented distribution card: horizontal proportional bar +
 * hairline-divided 3-column metrics without nested box-in-box borders.
 */
export function DistributionBarCard({
  title,
  description,
  rightMeta,
  segments,
  footerLeft,
  footerRight,
  className,
}: DistributionBarCardProps) {
  return (
    <Card className={cn('flex h-full flex-col', className)}>
      <CardHeader className="pb-2">
        <div>
          <CardTitle>{title}</CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </div>
        {rightMeta && <CardAction>{rightMeta}</CardAction>}
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-between gap-4 pt-1">
        <div className="space-y-4">
          <div
            className="flex h-2 w-full overflow-hidden rounded-full bg-surface-recessed"
            aria-label={title}
          >
            {segments.map(
              (item) =>
                item.count > 0 && (
                  <div
                    key={item.key}
                    className={cn(item.colorClass, 'h-full transition-all duration-300')}
                    style={{ width: `${Math.max(4, item.pct)}%` }}
                    title={`${item.label}: ${item.count} (${item.pct}%)`}
                  />
                ),
            )}
          </div>
          <div className="grid grid-cols-1 divide-y divide-border-seam sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            {segments.map((item, idx) => (
              <div
                key={item.key}
                className={
                  idx === 0
                    ? 'py-1.5 sm:py-0 sm:pr-4'
                    : idx === segments.length - 1
                      ? 'py-1.5 sm:py-0 sm:pl-4'
                      : 'py-1.5 sm:px-4 sm:py-0'
                }
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground">
                    <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', item.colorClass)} />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="font-mono font-semibold text-foreground tabular-nums">
                    {item.count}
                  </span>
                </div>
                <div className="mt-1 text-2xs text-muted-foreground tabular-nums">{item.subtext}</div>
              </div>
            ))}
          </div>
        </div>
        {(footerLeft || footerRight) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-seam pt-2.5 text-2xs text-muted-foreground">
            <div>{footerLeft}</div>
            <div>{footerRight}</div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
