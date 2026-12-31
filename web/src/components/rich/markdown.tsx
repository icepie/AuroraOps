import { memo, isValidElement, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { Icon } from '../ui';
import { SyntaxCode } from './syntax-code';
import { defaultRichT as agentT, cn, copyText } from './utils';

function FencedCodeBlock({ code, language }: { code: string; language: string | null }) {
  const [copied, setCopied] = useState(false);
  const [softWrap, setSoftWrap] = useState(false);

  return (
    <div className="my-2 overflow-hidden rounded-md border border-border-seam bg-surface-recessed">
      <div className="flex items-center justify-between border-b border-border-seam/70 bg-surface-raised/40 py-1 pr-2 pl-3">
        <span className="font-mono text-[11px] font-medium text-muted-foreground uppercase">
          {language ?? 'text'}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label={agentT('code.wrap')}
            title={agentT('code.wrap')}
            aria-pressed={softWrap}
            className={cn(
              'inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground',
              softWrap && 'bg-surface-raised-solid text-foreground',
            )}
            onClick={() => setSoftWrap((v) => !v)}
          >
            <Icon name="textWrap" size={14} />
          </button>
          <button
            type="button"
            aria-label={copied ? agentT('common.copied') : agentT('common.copy')}
            title={copied ? agentT('common.copied') : agentT('common.copy')}
            className={cn(
              'inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground',
              copied && 'text-success',
            )}
            onClick={() => {
              copyText(code)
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
      </div>
      <pre
        className={cn(
          'code-highlight px-3 py-2.5 font-mono text-xs leading-5 select-text',
          softWrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'overflow-x-auto',
        )}
      >
        <SyntaxCode code={code} language={language} className="text-xs leading-5" />
      </pre>
    </div>
  );
}

const markdownComponents: Components = {
  p: (props) => <p className="my-2 first:mt-0 last:mb-0" {...props} />,
  a: (props) => (
    <a
      className="text-timeline-accent underline underline-offset-2 hover:opacity-80"
      target="_blank"
      rel="noreferrer"
      {...props}
    />
  ),
  pre: ({ children }) => {
    if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
      const language =
        /(?:^|\s)language-([^\s]+)/.exec(children.props.className ?? '')?.[1]?.toLowerCase() ?? null;
      return (
        <FencedCodeBlock
          code={String(children.props.children ?? '').replace(/\n$/, '')}
          language={language}
        />
      );
    }
    return <pre>{children}</pre>;
  },
  code: ({ children }) => (
    <code className="rounded border border-border-seam/70 bg-surface-recessed px-1.5 py-0.5 font-mono text-[0.84em] text-foreground">
      {children}
    </code>
  ),
  ul: (props) => <ul className="my-2 list-disc pl-5" {...props} />,
  ol: (props) => <ol className="my-2 list-decimal pl-5" {...props} />,
  li: (props) => <li className="my-0.5" {...props} />,
  blockquote: (props) => (
    <blockquote
      className="my-2 border-l-2 border-border-seam pl-3 text-muted-foreground"
      {...props}
    />
  ),
  h1: (props) => <h1 className="mt-3 mb-1.5 text-base font-semibold first:mt-0" {...props} />,
  h2: (props) => <h2 className="mt-3 mb-1.5 text-base font-semibold first:mt-0" {...props} />,
  h3: (props) => <h3 className="mt-3 mb-1.5 text-sm font-semibold first:mt-0" {...props} />,
  h4: (props) => <h4 className="mt-3 mb-1 text-sm font-semibold first:mt-0" {...props} />,
  hr: () => <hr className="my-3 border-border-seam" />,
  table: (props) => (
    <div className="my-2 max-w-full overflow-x-auto">
      <table className="min-w-max border-collapse text-xs" {...props} />
    </div>
  ),
  th: (props) => (
    <th
      className="border border-border-seam bg-surface-recessed px-2.5 py-1.5 text-left font-semibold text-foreground"
      {...props}
    />
  ),
  td: (props) => <td className="border border-border-seam px-2.5 py-1.5 text-left" {...props} />,
  img: (props) => <img loading="lazy" decoding="async" className="max-w-full rounded-md" {...props} />,
};

export const Markdown = memo(function Markdown({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'text-sm leading-relaxed break-words text-foreground select-text',
        className,
      )}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={markdownComponents}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
