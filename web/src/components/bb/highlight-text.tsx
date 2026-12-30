/* Safe keyword match highlighter using Veynode warm-amber highlight token. */
import React, { useMemo } from 'react';

export interface HighlightTextProps {
  text: string | number | null | undefined;
  query?: string | null;
  className?: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const HighlightText: React.FC<HighlightTextProps> = ({ text, query, className }) => {
  const str = text == null ? '' : String(text);
  const trimmed = (query ?? '').trim();

  const parts = useMemo(() => {
    if (!trimmed || !str) return null;
    const tokens = trimmed
      .split(/\s+/)
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp);
    if (tokens.length === 0) return null;
    const rx = new RegExp(`(${tokens.join('|')})`, 'gi');
    return str.split(rx);
  }, [str, trimmed]);

  if (!parts || parts.length <= 1) {
    return <span className={className}>{str}</span>;
  }

  return (
    <span className={className}>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <mark key={idx} className="a-highlight">
            {part}
          </mark>
        ) : (
          <React.Fragment key={idx}>{part}</React.Fragment>
        ),
      )}
    </span>
  );
};
