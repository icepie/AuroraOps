/* Sortable, multi-select directory table with file-type semantic icons and drag-drop upload overlay. */
import { useState } from 'react';
import {
  Button,
  Card,
  Empty,
  Icon,
  PendingRows,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tooltip,
  cn,
} from '../../../components/ui';
import { formatBytes } from '../monitor-primitives';
import {
  classifyEntry,
  formatModTime,
  type FileCategory,
  type FileSortDir,
  type FileSortField,
  type RemoteFileEntry,
} from './types';

function FileTypeGlyph({ entry }: { entry: RemoteFileEntry }) {
  const cat: FileCategory = classifyEntry(entry);
  const colorClass: Record<FileCategory, string> = {
    folder: 'text-primary',
    image: 'text-emerald-500',
    code: 'text-sky-500',
    config: 'text-amber-500',
    markdown: 'text-violet-500',
    script: 'text-teal-500',
    archive: 'text-orange-500',
    log: 'text-muted-foreground',
    generic: 'text-muted-foreground',
  };

  if (cat === 'folder') {
    return <Icon name="folder" size={14} className={cn('shrink-0', colorClass[cat])} />;
  }
  if (cat === 'image') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={cn('shrink-0', colorClass[cat])} aria-hidden="true">
        <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
        <circle cx="5.75" cy="6" r="1.1" />
        <path d="M2.5 11.5l3.25-3 2.5 2.25 2.25-2 3 2.75" />
      </svg>
    );
  }
  if (cat === 'code' || cat === 'script') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" className={cn('shrink-0', colorClass[cat])} aria-hidden="true">
        <path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5M9 3.5l-2 9" />
      </svg>
    );
  }
  if (cat === 'archive') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={cn('shrink-0', colorClass[cat])} aria-hidden="true">
        <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
        <path d="M8 2.5v11M6.5 5h3M6.5 7.5h3M6.5 10h3" />
      </svg>
    );
  }
  return <Icon name="file" size={14} className={cn('shrink-0', colorClass[cat])} />;
}

interface FileEntryListProps {
  cwd: string;
  entries: RemoteFileEntry[];
  loading: boolean;
  online: boolean;
  activePath: string;
  openingPath: string;
  hasOpenTabs: boolean;
  compact?: boolean;
  sortField: FileSortField;
  sortDir: FileSortDir;
  selectedPaths: ReadonlySet<string>;
  onToggleSort: (field: FileSortField) => void;
  onToggleSelect: (path: string) => void;
  onToggleSelectAll: () => void;
  onClearSelection: () => void;
  onBatchDelete: () => void;
  onBatchDownload: () => void;
  onOpen: (entry: RemoteFileEntry) => void;
  onDownload: (entry: RemoteFileEntry) => void;
  onRename: (entry: RemoteFileEntry) => void;
  onDelete: (entry: RemoteFileEntry) => void;
  onContextMenu: (x: number, y: number, entry: RemoteFileEntry) => void;
  onDropFiles: (files: FileList) => void;
}

export function FileEntryList({
  cwd,
  entries,
  loading,
  online,
  activePath,
  openingPath,
  hasOpenTabs,
  compact = false,
  sortField,
  sortDir,
  selectedPaths,
  onToggleSort,
  onToggleSelect,
  onToggleSelectAll,
  onClearSelection,
  onBatchDelete,
  onBatchDownload,
  onOpen,
  onDownload,
  onRename,
  onDelete,
  onContextMenu,
  onDropFiles,
}: FileEntryListProps) {
  const [dragActive, setDragActive] = useState(false);

  const dirCount = entries.filter((e) => e.isDir).length;
  const fileCount = entries.length - dirCount;
  const totalBytes = entries.reduce((sum, e) => sum + (e.isDir ? 0 : e.size), 0);

  const selectedCount = selectedPaths.size;
  const allSelected = entries.length > 0 && entries.every((e) => selectedPaths.has(e.path));
  const selectedFileCount = entries.filter((e) => !e.isDir && selectedPaths.has(e.path)).length;

  const renderSortArrow = (field: FileSortField) => {
    if (sortField !== field) return null;
    return <span className="ml-1 text-[10px] opacity-80">{sortDir === 'asc' ? '▲' : '▼'}</span>;
  };

  const showModTime = !hasOpenTabs && !compact;

  return (
    <Card
      onDragOver={(e) => {
        if (!online) return;
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={(e) => {
        setDragActive(false);
        if (!online) return;
        if (e.dataTransfer.files?.length) {
          e.preventDefault();
          onDropFiles(e.dataTransfer.files);
        }
      }}
      className={cn(
        'relative flex min-h-0 flex-1 flex-col overflow-hidden transition-shadow',
        dragActive && 'ring-2 ring-primary ring-inset',
      )}
    >
      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-1.5 bg-primary/10 backdrop-blur-[1px]">
          <Icon name="export" size={20} className="text-primary" />
          <span className="text-xs font-medium text-primary">
            松开鼠标上传文件至 {cwd || '当前目录'}
          </span>
        </div>
      )}

      {/* Batch Action Strip when rows are selected */}
      {selectedCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam bg-primary/8 px-3 py-1.5 text-xs">
          <span className="font-medium text-foreground">
            已选择 <span className="font-mono tabular-nums">{selectedCount}</span> 项
          </span>
          <div className="flex items-center gap-1.5">
            {selectedFileCount > 0 && (
              <Button kind="secondary" onClick={onBatchDownload}>
                <Icon name="download" size={12} />
                下载 ({selectedFileCount})
              </Button>
            )}
            <Button kind="destructive" disabled={!online} onClick={onBatchDelete}>
              <Icon name="delete" size={12} />
              删除 ({selectedCount})
            </Button>
            <Button kind="quiet" onClick={onClearSelection}>
              取消
            </Button>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        {loading && entries.length === 0 ? (
          <div className="p-4">
            <PendingRows />
          </div>
        ) : entries.length === 0 ? (
          <div className="p-8">
            <Empty title="当前目录为空" text={cwd || '暂无文件'} />
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8 px-2">
                  <input
                    type="checkbox"
                    aria-label="全选当前目录"
                    checked={allSelected}
                    onChange={onToggleSelectAll}
                    className="size-3.5 cursor-pointer accent-primary"
                  />
                </TableHead>
                <TableHead>
                  <button
                    type="button"
                    onClick={() => onToggleSort('name')}
                    className="inline-flex cursor-pointer items-center font-medium hover:text-foreground"
                  >
                    名称{renderSortArrow('name')}
                  </button>
                </TableHead>
                <TableHead className="w-24 text-right">
                  <button
                    type="button"
                    onClick={() => onToggleSort('size')}
                    className="inline-flex cursor-pointer items-center font-medium hover:text-foreground"
                  >
                    大小{renderSortArrow('size')}
                  </button>
                </TableHead>
                {showModTime && (
                  <TableHead className="hidden w-40 md:table-cell">
                    <button
                      type="button"
                      onClick={() => onToggleSort('modTime')}
                      className="inline-flex cursor-pointer items-center font-medium hover:text-foreground"
                    >
                      修改时间{renderSortArrow('modTime')}
                    </button>
                  </TableHead>
                )}
                <TableHead className="w-24 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => {
                const isActive = activePath === entry.path;
                const isOpening = openingPath === entry.path;
                const isSelected = selectedPaths.has(entry.path);
                return (
                  <TableRow
                    key={entry.path}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      onContextMenu(e.clientX, e.clientY, entry);
                    }}
                    className={cn(
                      'group transition-colors',
                      isActive && 'bg-state-active/60',
                      isSelected && !isActive && 'bg-primary/6',
                    )}
                  >
                    <TableCell className="w-8 px-2">
                      <input
                        type="checkbox"
                        aria-label={`选择 ${entry.name}`}
                        checked={isSelected}
                        onChange={() => onToggleSelect(entry.path)}
                        className="size-3.5 cursor-pointer accent-primary"
                      />
                    </TableCell>
                    <TableCell className="max-w-[260px]">
                      <button
                        type="button"
                        onClick={() => onOpen(entry)}
                        title={entry.path}
                        className="flex w-full min-w-0 cursor-pointer items-center gap-2 text-left text-xs font-medium text-foreground hover:underline"
                      >
                        <FileTypeGlyph entry={entry} />
                        <span className="truncate">{entry.name}</span>
                        {isOpening && (
                          <Icon
                            name="refresh"
                            size={11}
                            className="shrink-0 animate-spin text-muted-foreground"
                          />
                        )}
                      </button>
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                      {entry.isDir ? '—' : formatBytes(entry.size)}
                    </TableCell>
                    {showModTime && (
                      <TableCell className="hidden font-mono text-xs tabular-nums text-muted-foreground md:table-cell">
                        {formatModTime(entry.modTime)}
                      </TableCell>
                    )}
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-0.5 opacity-75 transition-opacity group-hover:opacity-100">
                        {!entry.isDir && (
                          <Tooltip label="下载">
                            <Button
                              kind="quiet"
                              size="icon"
                              aria-label={`下载 ${entry.name}`}
                              onClick={() => onDownload(entry)}
                            >
                              <Icon name="download" size={13} />
                            </Button>
                          </Tooltip>
                        )}
                        <Tooltip label="重命名">
                          <Button
                            kind="quiet"
                            size="icon"
                            aria-label={`重命名 ${entry.name}`}
                            disabled={!online}
                            onClick={() => onRename(entry)}
                          >
                            <Icon name="edit" size={13} />
                          </Button>
                        </Tooltip>
                        <Tooltip label="删除">
                          <Button
                            kind="quiet"
                            size="icon"
                            aria-label={`删除 ${entry.name}`}
                            disabled={!online}
                            onClick={() => onDelete(entry)}
                          >
                            <Icon name="delete" size={13} />
                          </Button>
                        </Tooltip>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>

      {/* Directory Footer Stats */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-seam bg-sidebar/60 px-3 py-1.5 text-2xs text-muted-foreground">
        <span className="font-mono tabular-nums">
          {dirCount} 个文件夹 · {fileCount} 个文件
          {totalBytes > 0 ? ` · ${formatBytes(totalBytes)}` : ''}
        </span>
        <span className="hidden text-subtle-foreground sm:inline">
          右键更多操作 · 拖拽文件至此上传
        </span>
      </div>
    </Card>
  );
}
