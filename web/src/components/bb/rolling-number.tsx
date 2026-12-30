/* Veynode rolling-digit numeric component (aligned with star_share_react / nicecode). */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from './utils';

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const sessionNumericHistory = new Map<string, string>();

export function clearRollingNumberHistory(): void {
  sessionNumericHistory.clear();
}

interface ParsedNumericText {
  prefix: string;
  integerPart: string;
  decimalPart: string;
  suffix: string;
  hasDigits: boolean;
}

function parseNumericText(raw: string): ParsedNumericText {
  const match = raw.match(/^([^0-9+-]*[+-]?)(\d[\d,]*)(\.\d+)?(.*)$/);
  if (!match) {
    return { prefix: '', integerPart: raw, decimalPart: '', suffix: '', hasDigits: false };
  }
  return {
    prefix: match[1] || '',
    integerPart: match[2] || '',
    decimalPart: match[3] || '',
    suffix: match[4] || '',
    hasDigits: true,
  };
}

function extractRightAnchoredIntDigits(parsed: ParsedNumericText): Map<number, number> {
  const map = new Map<number, number>();
  const digits = parsed.integerPart.split('').filter((c) => c >= '0' && c <= '9');
  for (let i = 0; i < digits.length; i += 1) {
    map.set(digits.length - i, Number(digits[i]));
  }
  return map;
}

function extractDecimalDigits(parsed: ParsedNumericText): Map<number, number> {
  const map = new Map<number, number>();
  const chars = parsed.decimalPart.split('');
  for (let i = 0; i < chars.length; i += 1) {
    if (chars[i] >= '0' && chars[i] <= '9') {
      map.set(i, Number(chars[i]));
    }
  }
  return map;
}

interface DigitReelProps {
  digit: number;
  initialDigit: number;
  animate: boolean;
  delayMs?: number;
}

const DigitReel: React.FC<DigitReelProps> = ({ digit, initialDigit, animate, delayMs = 0 }) => {
  const [shown, setShown] = useState<number>(() => (animate ? initialDigit : digit));
  const mountedRef = useRef(false);

  useEffect(() => {
    if (!animate) {
      setShown(digit);
      mountedRef.current = true;
      return undefined;
    }
    if (!mountedRef.current) {
      mountedRef.current = true;
      if (initialDigit !== digit && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        let frame2 = 0;
        const frame1 = window.requestAnimationFrame(() => {
          frame2 = window.requestAnimationFrame(() => setShown(digit));
        });
        return () => {
          window.cancelAnimationFrame(frame1);
          if (frame2) window.cancelAnimationFrame(frame2);
        };
      }
      setShown(digit);
      return undefined;
    }
    setShown(digit);
    return undefined;
  }, [digit, initialDigit, animate]);

  return (
    <span className="a-digit-reel" aria-hidden="true">
      <span
        className="a-digit-track"
        style={{
          transform: `translate3d(0, -${shown * 10}%, 0)`,
          transitionDelay: `${delayMs}ms`,
        }}
      >
        {DIGITS.map((d) => (
          <span key={d} className="a-digit-cell">
            {d}
          </span>
        ))}
      </span>
    </span>
  );
};

export interface RollingNumberProps {
  /** Pre-formatted numeric string (e.g. "98.4%", "1,248", "250 ms") or number. */
  value: string | number;
  /** Softened styling on currency symbols, decimals, and trailing units (default true). */
  styledParts?: boolean;
  /** Roll from 0 on initial mount when no syncKey is provided (default false). */
  animateOnMount?: boolean;
  /** Session-scoped key: rolls once on first reveal, static on unchanged remount, smooth on updates. */
  syncKey?: string;
  className?: string;
}

export const RollingNumber: React.FC<RollingNumberProps> = ({
  value,
  styledParts = true,
  animateOnMount = false,
  syncKey,
  className,
}) => {
  const raw = typeof value === 'number' ? value.toLocaleString('zh-CN') : String(value);
  const parsed = useMemo(() => parseNumericText(raw), [raw]);
  const animate = !prefersReducedMotion();

  const baselineRef = useRef<{ key: string | undefined; prevRaw: string | undefined } | null>(null);
  if (!baselineRef.current || baselineRef.current.key !== syncKey) {
    baselineRef.current = {
      key: syncKey,
      prevRaw: syncKey ? sessionNumericHistory.get(syncKey) : undefined,
    };
  }

  useEffect(() => {
    if (syncKey) {
      sessionNumericHistory.set(syncKey, raw);
    }
  }, [syncKey, raw]);

  if (!parsed.hasDigits) {
    return <span className={cn('tabular-nums', className)}>{raw}</span>;
  }

  const prevRaw = baselineRef.current.prevRaw;
  const shouldRollFromZeroOnMount = syncKey ? prevRaw === undefined : animateOnMount;
  const prevParsed = prevRaw !== undefined && prevRaw !== raw ? parseNumericText(prevRaw) : null;
  const prevIntDigits = prevParsed?.hasDigits ? extractRightAnchoredIntDigits(prevParsed) : null;
  const prevDecDigits = prevParsed?.hasDigits ? extractDecimalDigits(prevParsed) : null;

  const isCurrencyPrefix = /[¥$€£]$/.test(parsed.prefix.trim());
  const intChars = parsed.integerPart.split('');
  const decChars = parsed.decimalPart.split('');
  const totalIntDigits = intChars.filter((c) => c >= '0' && c <= '9').length;

  let intDigitIndexFromRight = totalIntDigits;
  const intNodes = intChars.map((ch, idx) => {
    if (ch >= '0' && ch <= '9') {
      const place = intDigitIndexFromRight;
      intDigitIndexFromRight -= 1;
      const delay = Math.min(place - 1, 5) * 18;
      const targetDigit = Number(ch);
      const initialDigit = prevIntDigits
        ? (prevIntDigits.get(place) ?? 0)
        : shouldRollFromZeroOnMount
          ? 0
          : targetDigit;
      return (
        <DigitReel
          key={`int-d-${place}`}
          digit={targetDigit}
          initialDigit={initialDigit}
          animate={animate}
          delayMs={delay}
        />
      );
    }
    return (
      <span key={`int-sep-${intChars.length - idx}`} className="a-num-sep" aria-hidden="true">
        {ch}
      </span>
    );
  });

  const decNodes = decChars.map((ch, idx) => {
    if (ch >= '0' && ch <= '9') {
      const targetDigit = Number(ch);
      const initialDigit = prevDecDigits
        ? (prevDecDigits.get(idx) ?? 0)
        : shouldRollFromZeroOnMount
          ? 0
          : targetDigit;
      return (
        <DigitReel
          key={`dec-d-${idx}`}
          digit={targetDigit}
          initialDigit={initialDigit}
          animate={animate}
          delayMs={idx * 14}
        />
      );
    }
    return (
      <span key={`dec-sep-${idx}`} className="a-num-sep" aria-hidden="true">
        {ch}
      </span>
    );
  });

  return (
    <span
      data-slot="rolling-number"
      className={cn('a-rolling-num inline-flex items-baseline tabular-nums', className)}
      aria-label={raw}
    >
      <span className="sr-only">{raw}</span>
      {parsed.prefix && (
        <span
          aria-hidden="true"
          className={cn(
            styledParts && isCurrencyPrefix && 'mr-[0.1em] text-[0.76em] font-semibold opacity-80',
          )}
        >
          {parsed.prefix}
        </span>
      )}
      <span className="inline-flex items-baseline" aria-hidden="true">
        {intNodes}
      </span>
      {decNodes.length > 0 && (
        <span
          aria-hidden="true"
          className={cn(
            'inline-flex items-baseline',
            styledParts &&
              (isCurrencyPrefix ? 'text-[0.78em] font-semibold opacity-75' : 'text-[0.88em] opacity-85'),
          )}
        >
          {decNodes}
        </span>
      )}
      {parsed.suffix && (
        <span
          aria-hidden="true"
          className={cn(
            styledParts &&
              (parsed.suffix.trimStart().startsWith('%')
                ? 'ml-[0.04em] text-[0.76em] font-semibold opacity-78'
                : 'ml-[0.22em] text-[0.74em] font-semibold opacity-78'),
          )}
        >
          {parsed.suffix.trimStart()}
        </span>
      )}
    </span>
  );
};
