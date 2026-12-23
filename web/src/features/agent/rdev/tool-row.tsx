import { Fragment, useState } from 'react';
import { Icon } from '../../../components/ui';
import { DisclosureBody } from './disclosure-body';
import { CommandOutputBody } from './command-output';
import { SyntaxCode } from './syntax-code';
import { ToolIcon } from './tool-icon';
import { cn } from './compat';
import {
  PAST_ROW_DIM_CLASS,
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
  return (
    <div
      className={cn(
        !embedded && 'overflow-hidden rounded-lg border bg-card',
        !embedded && (tool.isError ? 'border-surface-destructive-border' : 'border-border'),
      )}
    >
      <div
        className={cn(
          'max-h-72 overflow-auto font-mono text-xs leading-tight whitespace-pre text-foreground select-text',
          !embedded && 'px-4 py-3',
          embedded && tool.isError && 'text-destructive-text',
        )}
      >
        <SyntaxCode code={result || '…'} language={lang} />
      </div>
    </div>
  );
}

function ToolRowBody({ tool, t }: { tool: ToolItem; t: Translator }) {
  const kind = workKindOf(tool.name);
  if (kind === 'command') return <CommandOutputBody tool={tool} />;
  const hasArgs = argsEntries(tool.args).length > 0;
  const hasResult = tool.done || Boolean(tool.result);
  if (!hasArgs && !hasResult) return null;
  return (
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
  );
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
  const kind = workKindOf(tool.name);
  const open = userOpen ?? (kind === 'command' && !tool.done);
  const verb = rowVerb(tool, t);
  const target = rowTarget(tool);
  const dur = toolDurationMs(tool);
  const stats = diffStatsOf(tool.diff);
  const running = !tool.done;

  const trailing = (
    <>
      {stats && (
        <span className="shrink-0 tabular-nums">
          {stats.added > 0 && <span className="text-diff-added">+{stats.added}</span>}
          {stats.added > 0 && stats.removed > 0 && ' '}
          {stats.removed > 0 && <span className="text-diff-removed">-{stats.removed}</span>}
        </span>
      )}
      {dur !== null && dur > 1000 && (
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {formatDuration(dur)}
        </span>
      )}
      {running ? (
        <Icon name="spinner" className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
      ) : tool.isError ? (
        <Icon name="circleX" className="size-3.5 shrink-0 text-destructive-text" />
      ) : (
        <Icon name="circleCheck" className="size-3.5 shrink-0 text-success-foreground" />
      )}
      <Icon
        name="chevronRight"
        className={cn(
          'pointer-events-none size-3 shrink-0 origin-center text-subtle-foreground/60 transition-[opacity,rotate] duration-200 ease-out',
          open
            ? 'rotate-90'
            : 'opacity-0 group-hover/toggle:opacity-100 group-focus-within/toggle:opacity-100',
        )}
      />
    </>
  );

  return (
    <div className={cn('w-full', dimmed && !open && PAST_ROW_DIM_CLASS)}>
      <button
        type="button"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
        className="group/toggle flex w-full max-w-full cursor-pointer items-center gap-1 overflow-hidden px-2 py-0 text-left text-sm leading-5 text-muted-foreground transition-colors hover:text-foreground"
      >
        <ToolIcon name={tool.name} className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0">{verb}</span>
        <span className="min-w-0 flex-1 truncate font-medium text-foreground opacity-70">
          {target}
        </span>
        {trailing}
      </button>
      <DisclosureBody open={open}>
        <div className="flex flex-col gap-1.5 px-2 pb-1 pt-0.5">
          <ToolRowBody tool={tool} t={t} />
        </div>
      </DisclosureBody>
    </div>
  );
}

export function BundleRow({
  bundle,
  t,
  dimmed = false,
}: {
  bundle: ToolBundle;
  t: Translator;
  dimmed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={cn('w-full', dimmed && !open && PAST_ROW_DIM_CLASS)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="group/toggle flex w-full max-w-full cursor-pointer items-center gap-1 overflow-hidden px-2 py-0 text-left text-sm leading-5 text-muted-foreground transition-colors hover:text-foreground"
      >
        <ToolIcon name={bundle.tools[0].name} className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0">{bundleSegment(bundle, t)}</span>
        <span className="min-w-0 flex-1" />
        <Icon
          name="chevronRight"
          className={cn(
            'pointer-events-none size-3 shrink-0 origin-center text-subtle-foreground/60 transition-[opacity,rotate] duration-200 ease-out',
            open ? 'rotate-90' : 'opacity-0 group-hover/toggle:opacity-100 group-focus-within/toggle:opacity-100',
          )}
        />
      </button>
      <DisclosureBody open={open}>
        <div className="flex flex-col">
          {bundle.tools.map((tool) => (
            <ToolRow key={tool.id} tool={tool} t={t} />
          ))}
        </div>
      </DisclosureBody>
    </div>
  );
}
