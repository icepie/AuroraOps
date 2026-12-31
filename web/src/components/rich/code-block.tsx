import { useState, type ReactNode } from 'react';
import { Icon } from '../ui';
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
      <div className="flex items-center justify-between border-b border-border-seam/70 bg-surface-raised/40 py-1 pr-1.5 pl-3">
        <span className="font-mono text-[11px] font-medium text-muted-foreground uppercase">{label ?? ''}</span>
        <button
          type="button"
          aria-label={copied ? agentT('common.copied') : agentT('common.copy')}
          title={copied ? agentT('common.copied') : agentT('common.copy')}
          className={cn(
            'inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground',
            copied && 'text-success',
          )}
          onClick={() => {
            copyText(copyValue)
              .then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              })
              .catch(() => {});
          }}
        >
          <Icon name={copied ? 'check' : 'copy'} size={14} />
        </button>
      </div>
      <pre className="code-highlight overflow-x-auto px-3 py-2.5 font-mono text-xs leading-5 whitespace-pre select-text">
        {typeof children === 'string' ? (
          <SyntaxCode code={children} language={language ?? 'json'} />
        ) : (
          children
        )}
      </pre>
    </div>
  );
}
