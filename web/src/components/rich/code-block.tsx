import { useState, type ReactNode } from 'react';
import { SyntaxCode } from './syntax-code';
import { defaultRichT as agentT, cn, copyText } from './utils';

export function CodeBlock({
  children,
  className,
  label,
  copyValue,
  language,
}: {
  children?: ReactNode;
  className?: string;
  label?: string;
  copyValue?: string;
  language?: string;
}) {
  const [copied, setCopied] = useState(false);
  if (copyValue === undefined) {
    return (
      <pre
        className={cn(
          'overflow-x-auto rounded-md border border-border-seam bg-surface-recessed px-3 py-2 font-mono text-xs leading-5 whitespace-pre text-foreground select-all',
          className,
        )}
      >
        {typeof children === 'string' ? (
          <SyntaxCode code={children} language={language ?? 'json'} />
        ) : (
          children
        )}
      </pre>
    );
  }
  return (
    <div
      className={cn(
        'overflow-hidden rounded-md border border-border-seam bg-surface-recessed',
        className,
      )}
    >
      <div className="flex items-center justify-between pt-1.5 pr-1.5 pl-3">
        <span className="font-mono text-xs text-muted-foreground uppercase">{label ?? ''}</span>
        <button
          type="button"
          aria-label={agentT('common.copy')}
          className="inline-flex h-6 cursor-pointer items-center justify-center rounded px-1.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => {
            copyText(copyValue)
              .then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              })
              .catch(() => {});
          }}
        >
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 pt-1 pb-3 font-mono text-xs whitespace-pre select-text">
        {typeof children === 'string' ? (
          <SyntaxCode code={children} language={language ?? 'json'} />
        ) : (
          children
        )}
      </pre>
    </div>
  );
}
