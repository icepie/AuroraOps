import { Fragment, useState } from 'react';
import { DisclosureBody } from './disclosure-body';
import { CommandOutputBody } from './command-output';
import { SyntaxCode } from './syntax-code';
import { cn } from './compat';
import {
  bundleSegment,
  diffStatsOf,
  formatDuration,
  rowTarget,
  rowVerb,
  toolDurationMs,
  workKindOf,
  type ToolBundle,
} from './transcript-rows';
import type { ToolItem, Translator } from './types';

function parseArgs(args: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(args);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function pathArgOf(tool: ToolItem): string | null {
  const path = parseArgs(tool.args)?.path;
  return typeof path === 'string' && path ? path : null;
}

function formatArgValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value, null, 2) ?? 'undefined';
}

function argsEntries(args: string): [string, string][] {
  const parsed = parseArgs(args);
  return parsed
    ? Object.entries(parsed).map(([k, v]) => [k, formatArgValue(v)])
    : args.trim()
      ? [['args', args]]
      : [];
}

function ArgsBlock({ tool, t }: { tool: ToolItem; t: Translator }) {
  const [expanded, setExpanded] = useState(false);
  const entries = argsEntries(tool.args);
  if (entries.length === 0) return null;
  const joined = [tool.name, ...entries.map(([k, v]) => `${k}: ${v}`)].join('\n');
  const collapsible = joined.split('\n').length > 3 || joined.length > 240;

  return (
    <div className="font-mono text-xs leading-tight text-foreground select-text">
      <div className="relative">
        <div
          className={cn(
            'whitespace-pre-wrap break-words',
            collapsible && !expanded && 'line-clamp-3',
          )}
        >
          <span className="font-semibold">{tool.name}</span>
          {entries.map(([key, value]) => (
            <Fragment key={key}>
              {'\n'}
              <span className="text-muted-foreground">{key}: </span>
              <span>{value}</span>
            </Fragment>
          ))}
        </div>
        {collapsible && !expanded && (
          <div className="mt-1 flex justify-end">
            <button
              type="button"
              onClick={() => setExpanded(true)}
              aria-expanded={false}
              className="text-[11px] text-timeline-accent hover:underline"
            >
              {t('agent.showMore')}
            </button>
          </div>
        )}
      </div>
      {collapsible && expanded && (
        <div className="mt-1 flex justify-end">
          <button
            type="button"
            onClick={() => setExpanded(false)}
            aria-expanded={true}
            className="text-[11px] text-timeline-accent hover:underline"
          >
            {t('agent.showLess')}
          </button>
        </div>
      )}
    </div>
  );
}

function ResultCard({ tool, embedded = false }: { tool: ToolItem; embedded?: boolean }) {
  const result = tool.result;
  const lang =
    tool.name === 'read_file'
      ? (pathArgOf(tool)?.split('.').pop() ?? 'text')
      : /^[\s]*[{[]/.test(result)
        ? 'json'
        : 'text';
  const content = (
    <div
      className={cn(
        'max-h-72 overflow-auto font-mono text-xs leading-5 whitespace-pre-wrap break-words text-foreground select-text',
        !embedded && 'rounded-lg border border-border bg-card px-3 py-2.5',
        embedded && tool.isError && 'text-destructive-text',
      )}
    >
      <SyntaxCode code={result || '…'} language={lang} />
    </div>
  );
  return content;
}

export function ToolRow({
  tool,
  t,
  dimmed = false,
}: {
  tool: ToolItem;
  t: Translator;
  dimmed?: boolean;
}) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? (!tool.done || tool.isError);
  const kind = workKindOf(tool.name);
  const verb = rowVerb(tool, t);
  const target = rowTarget(tool);
  const dur = toolDurationMs(tool);
  const stats = diffStatsOf(tool.diff);
  const hasArgs = argsEntries(tool.args).length > 0;
  const hasResult = tool.done || Boolean(tool.result);

  return (
    <div className={cn('w-full', dimmed && 'opacity-80')}>
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
        className="group/toggle flex w-full cursor-pointer items-center gap-1.5 px-1 py-0.5 text-left text-xs leading-5 text-muted-foreground transition-colors hover:text-foreground"
      >
        <span
          className={cn(
            'inline-block size-1.5 shrink-0 rounded-full',
            !tool.done
              ? 'animate-pulse bg-amber-500'
              : tool.isError
                ? 'bg-red-500'
                : 'bg-emerald-500',
          )}
        />
        <span className={cn('shrink-0 font-medium', !tool.done && 'animate-shine')}>{verb}</span>
        {target && (
          <span className="min-w-0 truncate font-mono text-[11px] text-foreground/85">
            {target}
          </span>
        )}
        {stats && (
          <span className="shrink-0 font-mono text-[11px] tabular-nums">
            <span className="text-emerald-500">+{stats.added}</span>{' '}
            <span className="text-red-400">-{stats.removed}</span>
          </span>
        )}
        {dur !== null && dur > 1000 && (
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
            {formatDuration(dur)}
          </span>
        )}
        <span
          className={cn(
            'ml-auto text-[10px] text-muted-foreground/70 transition-transform duration-200',
            open ? 'rotate-90' : '',
          )}
        >
          ▸
        </span>
      </button>

      <DisclosureBody open={open}>
        <div className="px-1 pt-1 pb-2">
          <div className="ms-1.5 space-y-2 border-l border-border-seam pl-3">
            {kind === 'command' ? (
              <CommandOutputBody tool={tool} />
            ) : (hasArgs || hasResult) && (
              <div
                className={cn(
                  'overflow-hidden rounded-lg border bg-card px-4 py-3',
                  tool.isError ? 'border-surface-destructive-border' : 'border-border',
                )}
              >
                {hasArgs && <ArgsBlock tool={tool} t={t} />}
                {hasResult && (
                  <div className={cn(hasArgs && 'mt-2 border-t border-border pt-2')}>
                    <ResultCard tool={tool} embedded />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </DisclosureBody>
    </div>
  );
}

export function BundleRow({ bundle, t }: { bundle: ToolBundle; t: Translator }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="w-full">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-1.5 px-1 py-0.5 text-left text-xs leading-5 text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className="inline-block size-1.5 shrink-0 rounded-full bg-emerald-500/80" />
        <span>{bundleSegment(bundle, t)}</span>
        <span
          className={cn(
            'ml-auto text-[10px] text-muted-foreground/70 transition-transform duration-200',
            open ? 'rotate-90' : '',
          )}
        >
          ▸
        </span>
      </button>
      <DisclosureBody open={open}>
        <div className="ms-1.5 space-y-1 border-l border-border-seam py-1 pl-3">
          {bundle.tools.map((tool) => (
            <ToolRow key={tool.id} tool={tool} t={t} dimmed />
          ))}
        </div>
      </DisclosureBody>
    </div>
  );
}
