/* File preview chrome: icon, click-to-copy path, refresh/copy/wrap actions,
 * collapsing secondary actions into a menu on narrow panes. Adapted from
 * rdev's file-preview-header.tsx to AuroraOps' Button/Dropdown/Tooltip. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Icon,
  Tooltip,
} from '../../../components/ui';
import { copyText } from './compat';
import { resolveFileIconName } from './file-visuals';
import type { Translator } from './types';

export function FilePreviewHeader({
  path,
  name,
  meta,
  content,
  loading,
  connected,
  wrap,
  onWrapChange,
  onRefresh,
  t,
}: {
  path: string;
  name: string;
  meta?: string;
  content: string | null;
  loading: boolean;
  connected: boolean;
  wrap: boolean;
  onWrapChange: (wrap: boolean) => void;
  onRefresh: () => void;
  t: Translator;
}) {
  const [narrow, setNarrow] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'path' | 'content' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const revision = useRef(0);
  const header = useRef<HTMLDivElement>(null);

  useEffect(
    () => () => {
      revision.current++;
      clearTimeout(timer.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const element = header.current;
    if (!element) return;
    const update = (width: number) => {
      if (width > 0) setNarrow(width < 460);
    };
    update(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => update(entries[0]?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const copy = async (kind: 'path' | 'content', text: string) => {
    const current = ++revision.current;
    let ok = true;
    try {
      await copyText(text);
    } catch {
      ok = false;
    }
    if (current !== revision.current) return;
    if (ok) {
      setCopyStatus(kind);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopyStatus(null), 2000);
    }
  };

  const copyPathLabel = t('agent.copyPath', { label: name });
  const copyContentLabel = t('agent.copyFileContents');
  const refreshLabel = t(loading ? 'agent.refreshingFile' : 'agent.refresh');
  const showWrap = content !== null;

  return (
    <div ref={header} className="mb-2 flex shrink-0 items-center gap-2 text-xs">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <Icon
          name={loading ? 'spinner' : resolveFileIconName(path)}
          className={`size-3.5 shrink-0 text-muted-foreground ${
            loading ? 'animate-spin motion-reduce:animate-none' : ''
          }`}
        />
        {loading && (
          <span role="status" className="sr-only">
            {refreshLabel}
          </span>
        )}
        <button
          type="button"
          aria-label={copyPathLabel}
          title={`${copyPathLabel}: ${path}`}
          onClick={() => void copy('path', path)}
          className="min-w-0 cursor-pointer truncate rounded-sm text-left font-medium text-foreground underline-offset-2 hover:underline focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        >
          {name}
        </button>
        {meta && (
          <span className="shrink-0 tabular-nums text-subtle-foreground">{meta}</span>
        )}
        {copyStatus === 'path' && (
          <span role="status" className="shrink-0 text-2xs text-success-foreground">
            {t('common.copied')}
          </span>
        )}
        {!narrow && (
          <>
            <Tooltip label={refreshLabel}>
              <Button
                kind="quiet"
                size="icon"
                aria-label={refreshLabel}
                onClick={onRefresh}
                disabled={!connected || loading}
              >
                <Icon name="refresh" size={14} />
              </Button>
            </Tooltip>
            {content !== null && (
              <Tooltip label={copyContentLabel}>
                <Button
                  kind="quiet"
                  size="icon"
                  aria-label={copyContentLabel}
                  onClick={() => void copy('content', content)}
                >
                  <Icon name={copyStatus === 'content' ? 'check' : 'copy'} size={14} />
                </Button>
              </Tooltip>
            )}
          </>
        )}
      </div>

      {narrow ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button kind="quiet" size="icon" aria-label={t('agent.fileActions')}>
              <Icon name="more" size={14} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-w-80">
            <DropdownMenuLabel className="break-all font-mono">{path}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void copy('path', path)}>
              <Icon name="copy" size={14} />
              {copyPathLabel}
            </DropdownMenuItem>
            {content !== null && (
              <DropdownMenuItem onSelect={() => void copy('content', content)}>
                <Icon name="copy" size={14} />
                {copyContentLabel}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={!connected || loading} onSelect={onRefresh}>
              <Icon name="refresh" size={14} />
              {refreshLabel}
            </DropdownMenuItem>
            {showWrap && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuCheckboxItem
                  checked={wrap}
                  onCheckedChange={(checked) => onWrapChange(Boolean(checked))}
                >
                  {t('agent.toggleWrap')}
                </DropdownMenuCheckboxItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        showWrap && (
          <Tooltip label={t('agent.toggleWrap')}>
            <Button
              kind="quiet"
              size="icon"
              aria-label={t('agent.toggleWrap')}
              aria-pressed={wrap}
              onClick={() => onWrapChange(!wrap)}
            >
              <Icon name="rows" size={14} />
            </Button>
          </Tooltip>
        )
      )}
    </div>
  );
}
