import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Icon,
  cn,
} from '../../../components/ui';

export type DesktopZoom = 'fit' | number;

export const DESKTOP_ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export function formatDesktopZoom(zoom: DesktopZoom): string {
  return zoom === 'fit' ? '适配' : `${Math.round(zoom * 100)}%`;
}

export function stepDesktopZoom(current: DesktopZoom, direction: 'in' | 'out'): DesktopZoom {
  const numeric = current === 'fit' ? 1 : current;
  if (direction === 'in') {
    const next = DESKTOP_ZOOM_STEPS.find((s) => s > numeric + 0.01);
    return next ?? DESKTOP_ZOOM_STEPS[DESKTOP_ZOOM_STEPS.length - 1];
  }
  const prev = [...DESKTOP_ZOOM_STEPS].reverse().find((s) => s < numeric - 0.01);
  return prev ?? DESKTOP_ZOOM_STEPS[0];
}

export function DesktopSvgIcon({
  name,
  size = 14,
  className,
}: {
  name: 'zoomIn' | 'zoomOut' | 'maximize' | 'minimize' | 'volumeOn' | 'volumeOff' | 'camera' | 'power';
  size?: number;
  className?: string;
}) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
    className: cn('shrink-0', className),
  };

  switch (name) {
    case 'zoomOut':
      return (
        <svg {...common}>
          <circle cx="7.25" cy="7.25" r="4.75" />
          <path d="M5.25 7.25h4M10.75 10.75L14 14" />
        </svg>
      );
    case 'zoomIn':
      return (
        <svg {...common}>
          <circle cx="7.25" cy="7.25" r="4.75" />
          <path d="M5.25 7.25h4M7.25 5.25v4M10.75 10.75L14 14" />
        </svg>
      );
    case 'maximize':
      return (
        <svg {...common}>
          <path d="M2.5 6V3.5a1 1 0 0 1 1-1H6M10 2.5h2.5a1 1 0 0 1 1 1V6M13.5 10v2.5a1 1 0 0 1-1 1H10M6 13.5H3.5a1 1 0 0 1-1-1V10" />
        </svg>
      );
    case 'minimize':
      return (
        <svg {...common}>
          <path d="M6 2.5V5a1 1 0 0 1-1 1H2.5M13.5 6H11a1 1 0 0 1-1-1V2.5M10 13.5V11a1 1 0 0 1 1-1h2.5M2.5 10H5a1 1 0 0 1 1 1v2.5" />
        </svg>
      );
    case 'volumeOn':
      return (
        <svg {...common}>
          <path d="M2.5 6.25h2.5l3.25-2.75v9L5 9.75H2.5a.75.75 0 0 1-.75-.75V7a.75.75 0 0 1 .75-.75Z" />
          <path d="M10.75 5.5a3.5 3.5 0 0 1 0 5M12.75 3.75a6 6 0 0 1 0 8.5" />
        </svg>
      );
    case 'volumeOff':
      return (
        <svg {...common}>
          <path d="M2.5 6.25h2.5l3.25-2.75v9L5 9.75H2.5a.75.75 0 0 1-.75-.75V7a.75.75 0 0 1 .75-.75Z" />
          <path d="M10.75 6.25l3.5 3.5M14.25 6.25l-3.5 3.5" />
        </svg>
      );
    case 'camera':
      return (
        <svg {...common}>
          <path d="M2.25 5.25a1.5 1.5 0 0 1 1.5-1.5h1.5l.85-1.25h3.8l.85 1.25h1.5a1.5 1.5 0 0 1 1.5 1.5v6.5a1.5 1.5 0 0 1-1.5 1.5h-8.5a1.5 1.5 0 0 1-1.5-1.5v-6.5Z" />
          <circle cx="8" cy="8.5" r="2.25" />
        </svg>
      );
    case 'power':
      return (
        <svg {...common}>
          <path d="M8 2.25v5M5.1 4.2a4.75 4.75 0 1 0 5.8 0" />
        </svg>
      );
  }
}

export function DesktopZoomControl({
  zoom,
  onChange,
  variant = 'toolbar',
  className,
}: {
  zoom: DesktopZoom;
  onChange: (next: DesktopZoom) => void;
  variant?: 'toolbar' | 'hud';
  className?: string;
}) {
  const isHud = variant === 'hud';
  const btnCls = isHud
    ? 'inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-40'
    : 'inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:opacity-40';

  return (
    <div
      role="group"
      aria-label="画面缩放"
      className={cn(
        'inline-flex items-center gap-0.5 rounded-lg p-0.5 select-none',
        isHud ? 'bg-white/10' : 'bg-surface-recessed',
        className,
      )}
    >
      <button
        type="button"
        aria-label="缩小画面"
        title="缩小"
        disabled={typeof zoom === 'number' && zoom <= DESKTOP_ZOOM_STEPS[0]}
        onClick={() => onChange(stepDesktopZoom(zoom, 'out'))}
        className={btnCls}
      >
        <DesktopSvgIcon name="zoomOut" size={13} />
      </button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="缩放比例"
            title="选择画面缩放模式"
            className={cn(
              'inline-flex h-6 min-w-[3.25rem] cursor-pointer items-center justify-center rounded-md px-1.5 font-mono text-[11px] tabular-nums transition-colors',
              isHud
                ? 'text-zinc-100 hover:bg-white/15'
                : 'text-foreground hover:bg-state-hover',
            )}
          >
            {formatDesktopZoom(zoom)}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center" sideOffset={6} className="min-w-32">
          <DropdownMenuItem onSelect={() => onChange('fit')}>
            <span className="flex-1">适配窗口</span>
            {zoom === 'fit' && <Icon name="check" className="size-3.5 shrink-0" />}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {DESKTOP_ZOOM_STEPS.map((step) => (
            <DropdownMenuItem key={step} onSelect={() => onChange(step)}>
              <span className="flex-1 font-mono tabular-nums">
                {Math.round(step * 100)}%{step === 1 ? ' (1:1)' : ''}
              </span>
              {zoom === step && <Icon name="check" className="size-3.5 shrink-0" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <button
        type="button"
        aria-label="放大画面"
        title="放大"
        disabled={typeof zoom === 'number' && zoom >= DESKTOP_ZOOM_STEPS[DESKTOP_ZOOM_STEPS.length - 1]}
        onClick={() => onChange(stepDesktopZoom(zoom, 'in'))}
        className={btnCls}
      >
        <DesktopSvgIcon name="zoomIn" size={13} />
      </button>
    </div>
  );
}
