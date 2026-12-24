/* Multi-tab file preview & inline editor pane with syntax highlighting, image zoom, and Tab-indent support. */
import { useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Icon,
  SegmentedControl,
  Textarea,
  Tooltip,
  cn,
} from '../../../components/ui';
import { detectLanguageLabel, highlightSourceCode } from '../code-highlight';
import { formatBytes } from '../monitor-primitives';
import type { FilePaneMode, OpenFileTab } from './types';

interface FilePreviewPaneProps {
  tabs: OpenFileTab[];
  activeTab: OpenFileTab;
  paneMode: FilePaneMode;
  online: boolean;
  savingFile: boolean;
  reloadingFile: boolean;
  copiedPath: string;
  compact?: boolean;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onCloseAllTabs: () => void;
  onPaneModeChange: (mode: FilePaneMode) => void;
  onEditContent: (path: string, nextContent: string) => void;
  onSave: () => void;
  onReload: (path: string) => void;
  onDownload: (tab: OpenFileTab) => void;
  onCopyContent: () => void;
  onCopyPath: (path: string) => void;
  onBackToList?: () => void;
}

export function FilePreviewPane({
  tabs,
  activeTab,
  paneMode,
  online,
  savingFile,
  reloadingFile,
  copiedPath,
  compact = false,
  onSelectTab,
  onCloseTab,
  onCloseAllTabs,
  onPaneModeChange,
  onEditContent,
  onSave,
  onReload,
  onDownload,
  onCopyContent,
  onCopyPath,
  onBackToList,
}: FilePreviewPaneProps) {
  const [wrapLines, setWrapLines] = useState(false);
  const [imageZoom, setImageZoom] = useState<'fit' | number>('fit');

  const activeDirty = Boolean(activeTab.isText && activeTab.content !== activeTab.savedContent);
  const lineCount = activeTab.isText ? activeTab.content.split('\n').length : 0;

  const highlightedHtml = useMemo(() => {
    if (!activeTab.isText || paneMode !== 'source') return '';
    return highlightSourceCode(activeTab.content, activeTab.name);
  }, [activeTab.content, activeTab.isText, activeTab.name, paneMode]);

  const isImagePreview =
    Boolean(activeTab.imageMime) &&
    (!activeTab.isText || activeTab.imageMime === 'image/svg+xml') &&
    paneMode === 'source';

  return (
    <Card className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Multi-tab strip */}
      <div className="flex min-h-9 shrink-0 items-center border-b border-border-seam bg-sidebar">
        {compact && onBackToList && (
          <Button
            kind="quiet"
            onClick={onBackToList}
            className="mx-1 shrink-0"
          >
            <Icon name="left" size={12} />
            列表
          </Button>
        )}
        <div
          role="tablist"
          aria-label="已打开文件"
          className="scrollbar-none flex min-w-0 flex-1 overflow-x-auto"
        >
          {tabs.map((tab) => {
            const isActive = tab.path === activeTab.path;
            const isDirty = tab.isText && tab.content !== tab.savedContent;
            return (
              <div
                key={tab.path}
                onMouseDown={(e) => {
                  // Middle-click closes tab
                  if (e.button === 1) {
                    e.preventDefault();
                    onCloseTab(tab.path);
                  }
                }}
                className={cn(
                  'flex shrink-0 items-center border-r border-border-seam',
                  isActive
                    ? 'bg-background text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  title={tab.path}
                  onClick={() => {
                    setImageZoom('fit');
                    onSelectTab(tab.path);
                  }}
                  className={cn(
                    'flex h-9 max-w-48 cursor-pointer items-center gap-1.5 border-t-2 px-3 text-xs',
                    isActive ? 'border-t-timeline-accent font-medium' : 'border-t-transparent',
                  )}
                >
                  <Icon name="file" size={13} className="shrink-0 opacity-75" />
                  <span className="truncate">{tab.name}</span>
                  {isDirty && (
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-warning"
                      title="有未保存更改"
                    />
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`关闭 ${tab.name}`}
                  onClick={() => onCloseTab(tab.path)}
                  className="mr-1 cursor-pointer rounded p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            );
          })}
        </div>
        {tabs.length > 1 && (
          <Tooltip label="关闭全部标签">
            <button
              type="button"
              aria-label="关闭全部标签"
              onClick={onCloseAllTabs}
              className="mx-1.5 shrink-0 cursor-pointer rounded px-1.5 py-1 text-2xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
            >
              全部关闭
            </button>
          </Tooltip>
        )}
      </div>

      {/* File Preview / Editor Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam bg-background px-3 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <Tooltip label="点击复制远程路径">
            <button
              type="button"
              onClick={() => onCopyPath(activeTab.path)}
              className="truncate cursor-pointer font-mono text-2xs text-muted-foreground hover:text-foreground"
              title={activeTab.path}
            >
              {activeTab.path}
            </button>
          </Tooltip>
          {activeTab.isText && (
            <Badge tone="neutral">{detectLanguageLabel(activeTab.name)}</Badge>
          )}
          <span className="shrink-0 font-mono text-2xs text-subtle-foreground tabular-nums">
            {formatBytes(activeTab.size)}
            {activeTab.isText ? ` · ${lineCount} 行` : ''}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {isImagePreview && (
            <div className="inline-flex items-center gap-0.5 rounded-md border border-border-seam bg-surface-recessed/60 p-0.5 text-2xs">
              <button
                type="button"
                onClick={() => setImageZoom((z) => (z === 'fit' ? 75 : Math.max(25, z - 25)))}
                className="cursor-pointer rounded px-1.5 py-0.5 text-muted-foreground hover:bg-state-hover hover:text-foreground"
                aria-label="缩小图片"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => setImageZoom((z) => (z === 'fit' ? 100 : 'fit'))}
                className="min-w-10 cursor-pointer rounded px-1.5 py-0.5 font-mono text-foreground hover:bg-state-hover"
              >
                {imageZoom === 'fit' ? '适配' : `${imageZoom}%`}
              </button>
              <button
                type="button"
                onClick={() => setImageZoom((z) => (z === 'fit' ? 125 : Math.min(300, z + 25)))}
                className="cursor-pointer rounded px-1.5 py-0.5 text-muted-foreground hover:bg-state-hover hover:text-foreground"
                aria-label="放大图片"
              >
                +
              </button>
            </div>
          )}

          {activeTab.isText && (
            <>
              <SegmentedControl<FilePaneMode>
                value={paneMode}
                onChange={onPaneModeChange}
                ariaLabel="文件查看模式"
                options={[
                  { value: 'source', label: '高亮预览' },
                  { value: 'edit', label: '编辑' },
                ]}
              />
              {paneMode === 'source' && (
                <Button
                  kind={wrapLines ? 'secondary' : 'quiet'}
                  onClick={() => setWrapLines((w) => !w)}
                >
                  {wrapLines ? '已换行' : '换行'}
                </Button>
              )}
              <Button kind="quiet" onClick={onCopyContent}>
                <Icon name={copiedPath === activeTab.path ? 'check' : 'copy'} size={13} />
                <span>{copiedPath === activeTab.path ? '已复制' : '复制'}</span>
              </Button>
              {activeDirty && (
                <Button
                  kind="primary"
                  disabled={savingFile || !online}
                  onClick={onSave}
                >
                  {savingFile ? '保存中…' : '保存'}
                </Button>
              )}
            </>
          )}

          <Tooltip label="重新读取">
            <Button
              kind="quiet"
              size="icon"
              aria-label="重新读取文件"
              disabled={!online || reloadingFile}
              onClick={() => onReload(activeTab.path)}
            >
              <Icon
                name="refresh"
                size={13}
                className={cn(reloadingFile && 'animate-spin motion-reduce:animate-none')}
              />
            </Button>
          </Tooltip>
          <Tooltip label="下载文件">
            <Button
              kind="quiet"
              size="icon"
              aria-label="下载文件"
              onClick={() => onDownload(activeTab)}
            >
              <Icon name="download" size={13} />
            </Button>
          </Tooltip>
        </div>
      </div>

      {/* File Body */}
      <div className="min-h-0 flex-1 overflow-auto">
        {isImagePreview ? (
          <div
            className="flex min-h-full items-center justify-center p-6"
            style={{
              backgroundImage:
                'radial-gradient(circle, color-mix(in srgb, var(--border-seam) 60%, transparent) 1px, transparent 1px)',
              backgroundSize: '14px 14px',
            }}
          >
            <img
              src={`data:${activeTab.imageMime};base64,${activeTab.rawBase64}`}
              alt={activeTab.name}
              style={
                imageZoom === 'fit'
                  ? undefined
                  : { width: `${imageZoom}%`, maxWidth: 'none', maxHeight: 'none' }
              }
              className={cn(
                'rounded border border-border-seam shadow-xs transition-all',
                imageZoom === 'fit' && 'max-h-full max-w-full object-contain',
              )}
            />
          </div>
        ) : activeTab.isText ? (
          paneMode === 'source' ? (
            <pre
              data-code-preview=""
              className={cn(
                'm-0 min-h-full bg-background py-3 pr-4 font-mono text-xs leading-6 text-foreground',
                wrapLines ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
              )}
            >
              <code
                className="code-highlight code-highlight-numbered block font-mono"
                dangerouslySetInnerHTML={{ __html: highlightedHtml }}
              />
            </pre>
          ) : (
            <div className="flex h-full flex-col gap-1.5 p-3">
              <Textarea
                value={activeTab.content}
                onChange={(e) => onEditContent(activeTab.path, e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    if (activeDirty && !savingFile && online) onSave();
                    return;
                  }
                  if (e.key === 'Tab') {
                    e.preventDefault();
                    const el = e.currentTarget;
                    const start = el.selectionStart ?? 0;
                    const end = el.selectionEnd ?? 0;
                    const next = `${activeTab.content.slice(0, start)}  ${activeTab.content.slice(end)}`;
                    onEditContent(activeTab.path, next);
                    window.requestAnimationFrame(() => {
                      el.selectionStart = el.selectionEnd = start + 2;
                    });
                  }
                }}
                className="min-h-0 flex-1 resize-none font-mono text-xs leading-6"
              />
              <div className="flex items-center justify-between text-2xs text-subtle-foreground">
                <span>Tab 缩进 2 空格 · Ctrl/Cmd+S 保存</span>
                {activeDirty ? (
                  <span className="text-warning">未保存修改</span>
                ) : (
                  <span>已同步</span>
                )}
              </div>
            </div>
          )
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-12 text-center text-xs text-muted-foreground">
            <Badge tone="neutral">二进制文件</Badge>
            <p>该文件为二进制格式，暂不支持在线预览或编辑，请直接下载查看。</p>
            <Button kind="primary" onClick={() => onDownload(activeTab)}>
              <Icon name="download" size={14} />
              下载文件
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}
