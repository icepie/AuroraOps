/* Veynode TraceSpark 6-frame geometric star & GPU-friendly spinner primitives. */
import React from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import Loading03Icon from '@hugeicons/core-free-icons/Loading03Icon';
import { cn } from './utils';

const STARS = [
  [1, 0, 3, 0],
  [4, 3.2, 1.8, 0],
  [8, 4.8, 1.5, 0],
  [6, 5.8, 1.8, 0],
  [6, 6.6, 1.9, 30],
  [6, 6.4, 2.7, 30],
] as const;
const STAR_SIZE = 16;

export interface VeynodeSparkProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** Pixel size of the star frame (default 16). */
  size?: number;
  running?: boolean;
}

export const VeynodeSpark: React.FC<VeynodeSparkProps> = ({
  size = 16,
  running = true,
  className,
  style,
  ...props
}) => (
  <span
    data-slot="trace-spark"
    data-running={running ? 'true' : undefined}
    aria-hidden="true"
    style={{ width: size, height: size, ...style }}
    className={cn('inline-block shrink-0 overflow-hidden text-[var(--a-primary-text)]', className)}
    ref={(el) => {
      if (!running || !el) return;
      try {
        el.parentElement?.getAnimations?.({ subtree: true }).forEach((anim) => {
          if (
            typeof CSSAnimation !== 'undefined' &&
            anim instanceof CSSAnimation &&
            /^(veynode-spark|veynode-shimmer)$/.test(anim.animationName) &&
            anim.playState !== 'paused'
          ) {
            anim.startTime = 0;
          }
        });
      } catch {
        /* ignore browsers without Web Animations API */
      }
    }}
    {...props}
  >
    <span className="veynode-spark-strip">
      <svg
        viewBox={`0 0 ${STARS.length * STAR_SIZE} ${STAR_SIZE}`}
        stroke="currentColor"
        strokeLinecap="round"
        fill="none"
        className="block w-full"
      >
        {STARS.map(([rays, reach, width, turn], i) => (
          <path
            key={i}
            strokeWidth={width}
            d={Array.from({ length: rays }, (_, ray) => {
              const angle = ((ray / rays) * 360 + turn - 90) * (Math.PI / 180);
              const to = [Math.cos(angle) * reach, Math.sin(angle) * reach].map((n) => n.toFixed(2));
              return `M${(i + 0.5) * STAR_SIZE} ${STAR_SIZE / 2}l${to.join(' ')}`;
            }).join('')}
          />
        ))}
      </svg>
    </span>
  </span>
);

export interface VeynodeSpinnerProps extends React.HTMLAttributes<HTMLSpanElement> {
  label?: string;
}

export const VeynodeSpinner: React.FC<VeynodeSpinnerProps> = ({
  label = '加载中',
  className,
  ...props
}) => (
  <span
    data-slot="spinner"
    role="status"
    aria-label={label}
    className={cn('inline-flex size-4 shrink-0 items-center justify-center animate-spin motion-reduce:animate-none', className)}
    {...props}
  >
    <HugeiconsIcon icon={Loading03Icon} className="size-full" aria-hidden="true" focusable="false" />
  </span>
);

export interface VeynodeLoadingLineProps extends React.HTMLAttributes<HTMLSpanElement> {
  label?: string;
  sparkSize?: number;
}

export const VeynodeLoadingLine: React.FC<VeynodeLoadingLineProps> = ({
  label = '正在加载…',
  sparkSize = 16,
  className,
  ...props
}) => (
  <span
    data-slot="trace-line"
    data-status="running"
    role="status"
    aria-live="polite"
    className={cn('inline-flex items-center gap-2 text-[13px] font-medium', className)}
    {...props}
  >
    <VeynodeSpark size={sparkSize} />
    <span data-slot="trace-title">{label}</span>
  </span>
);
