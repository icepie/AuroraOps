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
    ? 'inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-xs text-zinc-200 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-40'
    : 'inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:opacity-40';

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
        <span className="text-sm leading-none">−</span>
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
        <span className="text-sm leading-none">+</span>
      </button>
    </div>
  );
}
