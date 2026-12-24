/* Interactive breadcrumb + path navigation bar & action toolbar for remote FilesWorkspace. */
import { useEffect, useRef, useState } from 'react';
import { Button, Icon, Input, Tooltip, cn } from '../../../components/ui';
import { buildBreadcrumbs, type UploadProgressState } from './types';

interface FilePathBarProps {
  cwd: string;
  sep: string;
  homePath: string;
  parent: string;
  canBack: boolean;
  canForward: boolean;
  filter: string;
  showHidden: boolean;
  hiddenCount: number;
  loading: boolean;
  online: boolean;
  uploadProgress: UploadProgressState | null;
  compact?: boolean;
  onNavigate: (path: string) => void;
  onBack: () => void;
  onForward: () => void;
  onFilterChange: (value: string) => void;
  onToggleHidden: () => void;
  onOpenNewDir: () => void;
  onOpenNewFile: () => void;
  onTriggerUpload: () => void;
  onRefresh: () => void;
}

export function FilePathBar({
  cwd,
  sep,
  homePath,
  parent,
  canBack,
  canForward,
  filter,
  showHidden,
  hiddenCount,
  loading,
  online,
  uploadProgress,
  compact = false,
  onNavigate,
  onBack,
  onForward,
  onFilterChange,
  onToggleHidden,
  onOpenNewDir,
  onOpenNewFile,
  onTriggerUpload,
  onRefresh,
}: FilePathBarProps) {
  const [editingPath, setEditingPath] = useState(false);
  const [draftPath, setDraftPath] = useState(cwd);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraftPath(cwd);
  }, [cwd]);

  useEffect(() => {
    if (editingPath) {
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
    }
  }, [editingPath]);

  // Ctrl+L / Cmd+L focuses the path input bar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
        const active = document.activeElement;
        if (active && active.closest('[data-files-workspace]')) {
          e.preventDefault();
          setDraftPath(cwd);
          setEditingPath(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cwd]);

  const segments = buildBreadcrumbs(cwd, sep);

  const commitPath = () => {
    const trimmed = draftPath.trim();
    setEditingPath(false);
    if (trimmed && trimmed !== cwd) {
      onNavigate(trimmed);
    } else {
      setDraftPath(cwd);
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border-seam bg-card px-3 py-2.5">
      {/* Row 1: Navigation + Interactive Breadcrumb / Path Input */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border-seam bg-surface-recessed/60 p-0.5">
          <Tooltip label="后退">
            <Button
              kind="quiet"
              size="icon"
              aria-label="后退"
              disabled={!canBack || loading}
              onClick={onBack}
              className="size-7"
            >
              <Icon name="left" size={13} />
            </Button>
          </Tooltip>
          <Tooltip label="前进">
            <Button
              kind="quiet"
              size="icon"
              aria-label="前进"
              disabled={!canForward || loading}
              onClick={onForward}
              className="size-7"
            >
              <Icon name="right" size={13} />
            </Button>
          </Tooltip>
          <Tooltip label="返回上级目录">
            <Button
              kind="quiet"
              size="icon"
              aria-label="返回上级目录"
              disabled={!parent || loading}
              onClick={() => onNavigate(parent)}
              className="size-7"
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 12.5V3.5M4 7.5L8 3.5l4 4" />
              </svg>
            </Button>
          </Tooltip>
          {homePath && (
            <Tooltip label={`主目录 (${homePath})`}>
              <Button
                kind="quiet"
                size="icon"
                aria-label="主目录"
                disabled={loading || cwd === homePath}
                onClick={() => onNavigate(homePath)}
                className="size-7"
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M2.5 7.5L8 2.75l5.5 4.75" />
                  <path d="M4 6.75V13a.75.75 0 0 0 .75.75h6.5A.75.75 0 0 0 12 13V6.75" />
                </svg>
              </Button>
            </Tooltip>
          )}
        </div>

        {/* Interactive Breadcrumb Bar or Direct Path Input */}
        {editingPath ? (
          <form
            className="flex min-w-0 flex-1 items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              commitPath();
            }}
          >
            <Input
              ref={inputRef}
              value={draftPath}
              onChange={(e) => setDraftPath(e.target.value)}
              onBlur={commitPath}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setDraftPath(cwd);
                  setEditingPath(false);
                }
              }}
              placeholder="输入远程路径回车跳转…"
              className="h-8 font-mono text-xs"
              aria-label="当前远程路径"
            />
            <Button type="submit" disabled={loading}>
              前往
            </Button>
          </form>
        ) : (
          <div
            role="button"
            tabIndex={0}
            aria-label="当前路径面包屑，点击编辑路径"
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              setDraftPath(cwd);
              setEditingPath(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setDraftPath(cwd);
                setEditingPath(true);
              }
            }}
            className="scrollbar-none flex h-8 min-w-0 flex-1 cursor-text items-center gap-0.5 overflow-x-auto rounded-md border border-border-seam bg-surface-recessed/50 px-2 font-mono text-xs transition-colors hover:border-border-emphasis"
          >
            {segments.length === 0 ? (
              <span className="text-muted-foreground">{cwd || '加载目录中…'}</span>
            ) : (
              segments.map((seg, idx) => {
                const isLast = idx === segments.length - 1;
                return (
                  <span key={seg.path} className="inline-flex shrink-0 items-center">
                    {idx > 0 && (
                      <span className="mx-0.5 select-none text-subtle-foreground/70">/</span>
                    )}
                    <button
                      type="button"
                      disabled={loading || isLast}
                      onClick={() => onNavigate(seg.path)}
                      className={cn(
                        'rounded px-1.5 py-0.5 transition-colors',
                        isLast
                          ? 'cursor-default font-medium text-foreground'
                          : 'cursor-pointer text-muted-foreground hover:bg-state-hover hover:text-foreground',
                      )}
                    >
                      {seg.label}
                    </button>
                  </span>
                );
              })
            )}
            <span className="ml-auto shrink-0 pl-2">
              <Tooltip label="编辑路径 (Ctrl+L)">
                <button
                  type="button"
                  aria-label="编辑路径"
                  onClick={() => {
                    setDraftPath(cwd);
                    setEditingPath(true);
                  }}
                  className="cursor-pointer rounded p-1 text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="edit" size={12} />
                </button>
              </Tooltip>
            </span>
          </div>
        )}

        <Tooltip label="刷新目录">
          <Button
            size="icon"
            aria-label="刷新目录"
            disabled={loading}
            onClick={onRefresh}
            className="size-8 shrink-0"
          >
            <Icon
              name="refresh"
              size={14}
              className={cn(loading && 'animate-spin motion-reduce:animate-none')}
            />
          </Button>
        </Tooltip>
      </div>

      {/* Row 2: Search Filter + Hidden Toggle + File Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className={cn('relative', compact ? 'min-w-[120px] flex-1' : 'w-52 max-w-full')}>
            <Input
              value={filter}
              onChange={(e) => onFilterChange(e.target.value)}
              placeholder="搜索当前目录…"
              className="h-7 pr-7 text-xs"
              aria-label="筛选当前目录"
            />
            {filter && (
              <button
                type="button"
                aria-label="清空筛选"
                onClick={() => onFilterChange('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </div>

          <Tooltip label={showHidden ? '隐藏点文件（.*）' : `显示隐藏文件${hiddenCount > 0 ? `（${hiddenCount} 个）` : ''}`}>
            <button
              type="button"
              onClick={onToggleHidden}
              className={cn(
                'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-2xs font-medium transition-colors',
                showHidden
                  ? 'border-primary/40 bg-primary/10 text-primary'
                  : 'border-border-seam bg-background text-muted-foreground hover:bg-state-hover hover:text-foreground',
              )}
            >
              <span>.*</span>
              {!compact && <span>隐藏文件</span>}
              {hiddenCount > 0 && (
                <span className="font-mono text-[10px] opacity-75">({hiddenCount})</span>
              )}
            </button>
          </Tooltip>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button disabled={!online || loading} onClick={onOpenNewFile}>
            <Icon name="file" size={13} />
            {!compact && <span>新建文件</span>}
          </Button>
          <Button disabled={!online || loading} onClick={onOpenNewDir}>
            <Icon name="folder" size={13} />
            {!compact && <span>新建目录</span>}
          </Button>
          <Button
            kind="primary"
            disabled={!online || loading || Boolean(uploadProgress)}
            onClick={onTriggerUpload}
          >
            <Icon name="export" size={13} />
            <span>
              {uploadProgress
                ? `上传中 ${uploadProgress.completed}/${uploadProgress.total}`
                : '上传'}
            </span>
          </Button>
        </div>
      </div>

      {/* Inline Upload Progress Strip */}
      {uploadProgress && (
        <div className="flex items-center gap-2.5 rounded-md border border-primary/25 bg-primary/5 px-2.5 py-1.5 text-xs">
          <span className="truncate font-mono text-2xs text-foreground">
            正在上传：{uploadProgress.currentName}
          </span>
          <div className="h-1.5 min-w-[80px] flex-1 overflow-hidden rounded-full bg-border-seam">
            <div
              className="h-full rounded-full bg-primary transition-all duration-200"
              style={{
                width: `${Math.max(8, Math.round((uploadProgress.completed / Math.max(1, uploadProgress.total)) * 100))}%`,
              }}
            />
          </div>
          <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
            {uploadProgress.completed}/{uploadProgress.total}
          </span>
        </div>
      )}
    </div>
  );
}
