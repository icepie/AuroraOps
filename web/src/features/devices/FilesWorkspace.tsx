/* RDev-aligned remote file manager with multi-tab editor strip, sugar-high syntax highlighting, image preview, and inline edit mode. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Device } from '../../api/contracts';
import { createApiClient } from '../../api/client';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Empty,
  Feedback,
  Icon,
  Input,
  PendingRows,
  SegmentedControl,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  Tooltip,
  appToast,
  cn,
} from '../../components/ui';
import { ConfirmDialog } from '../../components/patterns';
import { useSession } from '../../state/session';
import { formatBytes } from './monitor-primitives';
import {
  detectImageMime,
  detectLanguageLabel,
  highlightSourceCode,
} from './code-highlight';

const request = () => createApiClient(window.location.href);

interface RemoteFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modTime: string;
  mode: string;
}

interface ListResp {
  path: string;
  parent: string;
  entries: RemoteFileEntry[];
}

interface ReadResp {
  path: string;
  name: string;
  size: number;
  isText: boolean;
  modTime: string;
  data: string;
}

interface OpenFileTab {
  path: string;
  name: string;
  size: number;
  isText: boolean;
  modTime: string;
  rawBase64: string;
  content: string;
  savedContent: string;
  imageMime: string | null;
}

type FilePaneMode = 'source' | 'edit';

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

function joinPath(base: string, name: string, sep: string): string {
  if (!base) return name;
  return base.endsWith(sep) ? `${base}${name}` : `${base}${sep}${name}`;
}

export function FilesWorkspace({
  device,
  online,
}: {
  device: Device;
  online: boolean;
}) {
  const { session } = useSession();
  const token = session?.token ?? '';
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const [sep, setSep] = useState('/');
  const [cwd, setCwd] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [parent, setParent] = useState('');
  const [entries, setEntries] = useState<RemoteFileEntry[]>([]);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [tabs, setTabs] = useState<OpenFileTab[]>([]);
  const [activePath, setActivePath] = useState('');
  const [paneMode, setPaneMode] = useState<FilePaneMode>('source');
  const [uploadingCount, setUploadingCount] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [renameTarget, setRenameTarget] = useState<RemoteFileEntry | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; entry: RemoteFileEntry } | null>(null);
  const [wrapLines, setWrapLines] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [reloadingFile, setReloadingFile] = useState(false);
  const [copiedPath, setCopiedPath] = useState('');

  const [newDirOpen, setNewDirOpen] = useState(false);
  const [newDirName, setNewDirName] = useState('');
  const [deleting, setDeleting] = useState<RemoteFileEntry | null>(null);
  const [closingTab, setClosingTab] = useState<OpenFileTab | null>(null);

  const activeTab = useMemo(
    () => tabs.find((t) => t.path === activePath) ?? null,
    [tabs, activePath],
  );
  const activeDirty = Boolean(activeTab && activeTab.isText && activeTab.content !== activeTab.savedContent);

  const highlightedHtml = useMemo(() => {
    if (!activeTab || !activeTab.isText || paneMode !== 'source') return '';
    return highlightSourceCode(activeTab.content, activeTab.name);
  }, [activeTab, paneMode]);

  const loadDir = useCallback(
    async (targetPath: string) => {
      if (!token || !device.id) return;
      setLoading(true);
      setError('');
      try {
        const res = await request()<ListResp>('/opsDevice/files/list', {
          token,
          query: { id: String(device.id), path: targetPath },
        });
        setCwd(res.path);
        setPathInput(res.path);
        setParent(res.parent || '');
        setEntries(Array.isArray(res.entries) ? res.entries : []);
      } catch (err) {
        setError(err instanceof Error ? err.message : '读取远程目录失败');
      } finally {
        setLoading(false);
      }
    },
    [token, device.id],
  );

  // Initialize home directory on device change
  useEffect(() => {
    setEntries([]);
    setTabs([]);
    setActivePath('');
    setPaneMode('source');
    setError('');
    if (!token || !device.id) return;
    let cancelled = false;
    setLoading(true);
    request()<{ home: string; separator: string }>('/opsDevice/files/home', {
      token,
      query: { id: String(device.id) },
    })
      .then((res) => {
        if (cancelled) return;
        setSep(res.separator || '/');
        void loadDir(res.home || '/');
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '设备当前未在线');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, device.id, loadDir]);

  const fetchAndOpenFile = useCallback(
    async (filePath: string, forceReload = false) => {
      if (!token || !device.id) return;
      if (!forceReload && tabs.some((t) => t.path === filePath)) {
        setActivePath(filePath);
        return;
      }
      if (forceReload) setReloadingFile(true);
      try {
        const res = await request()<ReadResp>('/opsDevice/files/read', {
          token,
          query: { id: String(device.id), path: filePath },
        });
        const imageMime = detectImageMime(res.name);
        const text = res.isText ? new TextDecoder().decode(b64ToBytes(res.data)) : '';
        const nextTab: OpenFileTab = {
          path: res.path,
          name: res.name,
          size: res.size,
          isText: res.isText,
          modTime: res.modTime,
          rawBase64: res.data,
          content: text,
          savedContent: text,
          imageMime,
        };
        setTabs((prev) => {
          const idx = prev.findIndex((t) => t.path === res.path);
          if (idx >= 0) {
            const copy = prev.slice();
            copy[idx] = nextTab;
            return copy;
          }
          return [...prev, nextTab];
        });
        setActivePath(res.path);
        if (!forceReload) setPaneMode('source');
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '打开文件失败');
      } finally {
        if (forceReload) setReloadingFile(false);
      }
    },
    [token, device.id, tabs],
  );

  const handleOpenEntry = useCallback(
    (entry: RemoteFileEntry) => {
      if (entry.isDir) {
        void loadDir(entry.path);
        return;
      }
      void fetchAndOpenFile(entry.path);
    },
    [loadDir, fetchAndOpenFile],
  );

  const forceCloseTab = (path: string) => {
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.path === path);
      if (idx === -1) return prev;
      const next = prev.filter((t) => t.path !== path);
      if (activePath === path) {
        const fallback = next[Math.min(idx, next.length - 1)]?.path ?? '';
        setActivePath(fallback);
      }
      return next;
    });
  };

  const closeTab = (path: string) => {
    const target = tabs.find((t) => t.path === path);
    if (target && target.isText && target.content !== target.savedContent) {
      setClosingTab(target);
      return;
    }
    forceCloseTab(path);
  };

  const handleDownload = useCallback(
    async (entry: Pick<RemoteFileEntry, 'path' | 'name'>) => {
      try {
        const cached = tabs.find((t) => t.path === entry.path && t.rawBase64);
        const rawB64 = cached
          ? cached.rawBase64
          : (
              await request()<ReadResp>('/opsDevice/files/read', {
                token,
                query: { id: String(device.id), path: entry.path },
              })
            ).data;
        const bytes = b64ToBytes(rawB64);
        const blob = new Blob([bytes.buffer as ArrayBuffer]);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = entry.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '下载文件失败');
      }
    },
    [token, device.id, tabs],
  );

  const handleSaveEditor = useCallback(async () => {
    if (!activeTab || !activeTab.isText) return;
    setSavingFile(true);
    try {
      const encoded = bytesToB64(new TextEncoder().encode(activeTab.content));
      await request()('/opsDevice/files/write', {
        token,
        method: 'POST',
        body: { deviceId: device.id, path: activeTab.path, data: encoded },
      });
      setTabs((prev) =>
        prev.map((t) =>
          t.path === activeTab.path
            ? { ...t, savedContent: t.content, size: new TextEncoder().encode(t.content).length }
            : t,
        ),
      );
      appToast.success(`已保存 ${activeTab.name}`);
      void loadDir(cwd);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '保存文件失败');
    } finally {
      setSavingFile(false);
    }
  }, [activeTab, token, device.id, cwd, loadDir]);

  const handleCopyContent = () => {
    if (!activeTab || !activeTab.isText || typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(activeTab.content).then(() => {
      setCopiedPath(activeTab.path);
      appToast.success('已复制文件内容到剪贴板');
      window.setTimeout(() => setCopiedPath((cur) => (cur === activeTab.path ? '' : cur)), 1500);
    });
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setUploadingCount((c) => c + files.length);
    let okCount = 0;
    try {
      for (const file of files) {
        if (file.size > 8 * 1024 * 1024) {
          appToast.warning(`${file.name} 超过单次上传 8 MB 上限，已跳过`);
          continue;
        }
        try {
          const buf = new Uint8Array(await file.arrayBuffer());
          const target = joinPath(cwd, file.name, sep);
          await request()('/opsDevice/files/write', {
            token,
            method: 'POST',
            body: { deviceId: device.id, path: target, data: bytesToB64(buf) },
          });
          okCount += 1;
        } catch (err) {
          appToast.error(`${file.name} 上传失败：${err instanceof Error ? err.message : '未知错误'}`);
        }
      }
      if (okCount > 0) {
        appToast.success(okCount === 1 ? `已上传 ${files[0].name}` : `已上传 ${okCount} 个文件`);
        void loadDir(cwd);
      }
    } finally {
      setUploadingCount((c) => Math.max(0, c - files.length));
    }
  };

  const handleRenameSubmit = async () => {
    if (!renameTarget) return;
    const nextName = renameValue.trim();
    if (!nextName || nextName === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    const dirPart = renameTarget.path.slice(0, renameTarget.path.length - renameTarget.name.length);
    const toPath = `${dirPart}${nextName}`;
    try {
      await request()('/opsDevice/files/rename', {
        token,
        method: 'POST',
        body: { deviceId: device.id, from: renameTarget.path, to: toPath },
      });
      setTabs((prev) =>
        prev.map((t) => (t.path === renameTarget.path ? { ...t, path: toPath, name: nextName } : t)),
      );
      if (activePath === renameTarget.path) setActivePath(toPath);
      appToast.success(`已重命名为 ${nextName}`);
      setRenameTarget(null);
      void loadDir(cwd);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '重命名失败');
    }
  };

  const handleMkdir = async () => {
    const name = newDirName.trim();
    if (!name) return;
    try {
      await request()('/opsDevice/files/mkdir', {
        token,
        method: 'POST',
        body: { deviceId: device.id, path: joinPath(cwd, name, sep) },
      });
      setNewDirName('');
      setNewDirOpen(false);
      appToast.success(`已创建文件夹 ${name}`);
      void loadDir(cwd);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '创建文件夹失败');
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    try {
      await request()('/opsDevice/files/delete', {
        token,
        method: 'POST',
        body: { deviceId: device.id, path: deleting.path },
      });
      closeTab(deleting.path);
      setDeleting(null);
      appToast.success('已删除');
      void loadDir(cwd);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '删除失败');
      setDeleting(null);
    }
  };

  const visibleEntries = useMemo(() => {
    const q = filter.trim().toLocaleLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLocaleLowerCase().includes(q));
  }, [entries, filter]);

  const lineCount = activeTab?.isText ? activeTab.content.split('\n').length : 0;

  return (
    <div className="space-y-3" data-files-workspace="">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 p-3">
          <Tooltip label="返回上级目录">
            <Button
              size="icon"
              aria-label="返回上级目录"
              disabled={!parent || loading}
              onClick={() => void loadDir(parent)}
            >
              <Icon name="left" size={14} />
            </Button>
          </Tooltip>

          <form
            className="flex min-w-0 flex-1 items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (pathInput.trim()) void loadDir(pathInput.trim());
            }}
          >
            <Input
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder="输入远程路径回车跳转…"
              className="font-mono text-xs"
              aria-label="当前远程路径"
            />
            <Button type="submit" disabled={loading}>
              前往
            </Button>
          </form>

          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="筛选当前目录…"
            className="w-40"
          />

          <Button disabled={!online || loading} onClick={() => setNewDirOpen((v) => !v)}>
            <Icon name="plus" size={14} />
            新建目录
          </Button>

          <Button
            kind="primary"
            disabled={!online || loading || uploadingCount > 0}
            onClick={() => uploadInputRef.current?.click()}
          >
            <Icon name="export" size={14} />
            {uploadingCount > 0 ? `正在上传 (${uploadingCount})…` : '上传文件'}
          </Button>
          <input
            ref={uploadInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void handleUploadFiles(e.target.files);
              e.target.value = '';
            }}
          />

          <Tooltip label="刷新目录">
            <Button
              size="icon"
              aria-label="刷新目录"
              disabled={loading}
              onClick={() => void loadDir(cwd)}
            >
              <Icon
                name="refresh"
                size={14}
                className={cn(loading && 'animate-spin motion-reduce:animate-none')}
              />
            </Button>
          </Tooltip>
        </CardContent>
      </Card>

      {newDirOpen && (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-2 p-3">
            <Input
              autoFocus
              value={newDirName}
              onChange={(e) => setNewDirName(e.target.value)}
              placeholder="输入新文件夹名称…"
              className="max-w-xs"
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleMkdir();
              }}
            />
            <Button kind="primary" onClick={() => void handleMkdir()}>
              创建
            </Button>
            <Button kind="quiet" onClick={() => setNewDirOpen(false)}>
              取消
            </Button>
          </CardContent>
        </Card>
      )}

      {renameTarget && (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-2 p-3">
            <span className="text-xs text-muted-foreground">重命名「{renameTarget.name}」为：</span>
            <Input
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className="max-w-xs"
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleRenameSubmit();
                if (e.key === 'Escape') setRenameTarget(null);
              }}
            />
            <Button kind="primary" onClick={() => void handleRenameSubmit()}>
              确认
            </Button>
            <Button kind="quiet" onClick={() => setRenameTarget(null)}>
              取消
            </Button>
          </CardContent>
        </Card>
      )}

      {contextMenu && (
        <div
          className="fixed inset-0 z-50"
          onClick={() => setContextMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setContextMenu(null);
          }}
        >
          <div
            style={{ left: Math.min(contextMenu.x, window.innerWidth - 168), top: Math.min(contextMenu.y, window.innerHeight - 160) }}
            className="fixed min-w-36 rounded-md border border-border-seam bg-popover p-1 shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                const entry = contextMenu.entry;
                setContextMenu(null);
                handleOpenEntry(entry);
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-state-hover"
            >
              <Icon name={contextMenu.entry.isDir ? 'folder' : 'file'} size={13} />
              <span>{contextMenu.entry.isDir ? '打开目录' : '查看 / 编辑'}</span>
            </button>
            {!contextMenu.entry.isDir && (
              <button
                type="button"
                onClick={() => {
                  const entry = contextMenu.entry;
                  setContextMenu(null);
                  void handleDownload(entry);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-state-hover"
              >
                <Icon name="download" size={13} />
                <span>下载文件</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const entry = contextMenu.entry;
                setContextMenu(null);
                setRenameTarget(entry);
                setRenameValue(entry.name);
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-state-hover"
            >
              <Icon name="edit" size={13} />
              <span>重命名</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const entry = contextMenu.entry;
                setContextMenu(null);
                setDeleting(entry);
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-destructive-text hover:bg-surface-destructive"
            >
              <Icon name="delete" size={13} />
              <span>删除</span>
            </button>
          </div>
        </div>
      )}

      {error ? (
        <Feedback title="无法读取远程文件" retry={() => void loadDir(cwd)}>
          {error}
        </Feedback>
      ) : (
        <div
          className={cn(
            'grid gap-3.5',
            tabs.length > 0
              ? 'grid-cols-1 xl:grid-cols-[minmax(320px,38%)_minmax(0,1fr)]'
              : 'grid-cols-1',
          )}
        >
          {/* Left: Directory Browser with drag-and-drop upload */}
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
                void handleUploadFiles(e.dataTransfer.files);
              }
            }}
            className={cn(
              'relative flex h-[calc(100vh-17.5rem)] min-h-[460px] flex-col overflow-hidden transition-shadow',
              dragActive && 'ring-2 ring-primary ring-inset',
            )}
          >
            {dragActive && (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-primary/10 text-xs font-medium text-primary">
                松开鼠标上传文件至 {cwd || '当前目录'}
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-auto">
              {loading && visibleEntries.length === 0 ? (
                <div className="p-4">
                  <PendingRows />
                </div>
              ) : visibleEntries.length === 0 ? (
                <div className="p-8">
                  <Empty title="当前目录为空" text={cwd || '暂无文件'} />
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>名称</TableHead>
                      <TableHead className="w-24 text-right">大小</TableHead>
                      {tabs.length === 0 && (
                        <TableHead className="hidden w-44 md:table-cell">修改时间</TableHead>
                      )}
                      <TableHead className="w-24 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleEntries.map((entry) => (
                      <TableRow
                        key={entry.path}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setContextMenu({ x: e.clientX, y: e.clientY, entry });
                        }}
                        className={cn(activePath === entry.path && 'bg-state-active/50')}
                      >
                        <TableCell className="max-w-[260px]">
                          <button
                            type="button"
                            onClick={() => handleOpenEntry(entry)}
                            className="flex w-full min-w-0 cursor-pointer items-center gap-2 text-left text-xs font-medium text-foreground hover:underline"
                          >
                            <Icon
                              name={entry.isDir ? 'folder' : 'file'}
                              size={14}
                              className={cn(
                                'shrink-0',
                                entry.isDir ? 'text-primary' : 'text-muted-foreground',
                              )}
                            />
                            <span className="truncate">{entry.name}</span>
                          </button>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums text-muted-foreground">
                          {entry.isDir ? '—' : formatBytes(entry.size)}
                        </TableCell>
                        {tabs.length === 0 && (
                          <TableCell className="hidden font-mono text-xs tabular-nums text-muted-foreground md:table-cell">
                            {entry.modTime.replace('T', ' ').replace('Z', '')}
                          </TableCell>
                        )}
                        <TableCell className="text-right">
                          <div className="inline-flex items-center gap-0.5">
                            {!entry.isDir && (
                              <Button
                                kind="quiet"
                                size="icon"
                                title="下载"
                                aria-label={`下载 ${entry.name}`}
                                onClick={() => void handleDownload(entry)}
                              >
                                <Icon name="download" size={13} />
                              </Button>
                            )}
                            <Button
                              kind="quiet"
                              size="icon"
                              title="重命名"
                              aria-label={`重命名 ${entry.name}`}
                              onClick={() => {
                                setRenameTarget(entry);
                                setRenameValue(entry.name);
                              }}
                            >
                              <Icon name="edit" size={13} />
                            </Button>
                            <Button
                              kind="quiet"
                              size="icon"
                              title="删除"
                              aria-label={`删除 ${entry.name}`}
                              onClick={() => setDeleting(entry)}
                            >
                              <Icon name="delete" size={13} />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </Card>

          {/* Right: RDev-aligned Multi-Tab Syntax Highlighted Preview & Editor */}
          {tabs.length > 0 && activeTab && (
            <Card className="flex h-[calc(100vh-17.5rem)] min-h-[460px] min-w-0 flex-col overflow-hidden bg-background">
              {/* RDev FileEditorTabs strip */}
              <div
                role="tablist"
                aria-label="已打开文件"
                className="scrollbar-none flex min-h-9 shrink-0 overflow-x-auto border-b border-border-seam bg-sidebar"
              >
                {tabs.map((tab) => {
                  const isActive = tab.path === activeTab.path;
                  const isDirty = tab.isText && tab.content !== tab.savedContent;
                  return (
                    <div
                      key={tab.path}
                      className={cn(
                        'flex shrink-0 items-center border-r border-border-seam',
                        isActive ? 'bg-background text-foreground' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        title={tab.path}
                        onClick={() => setActivePath(tab.path)}
                        className={cn(
                          'flex h-9 max-w-52 cursor-pointer items-center gap-1.5 border-t-2 px-3 text-xs',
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
                        onClick={() => closeTab(tab.path)}
                        className="mr-1 cursor-pointer rounded p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground"
                      >
                        <Icon name="close" size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>

              {/* File Preview Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam bg-background px-3 py-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-mono text-2xs text-muted-foreground" title={activeTab.path}>
                    {activeTab.path}
                  </span>
                  {activeTab.isText && (
                    <Badge tone="neutral">{detectLanguageLabel(activeTab.name)}</Badge>
                  )}
                  <span className="shrink-0 font-mono text-2xs text-subtle-foreground tabular-nums">
                    {formatBytes(activeTab.size)}
                    {activeTab.isText ? ` · ${lineCount} 行` : ''}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {activeTab.isText && (
                    <>
                      <SegmentedControl<FilePaneMode>
                        value={paneMode}
                        onChange={setPaneMode}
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
                      <Button kind="quiet" onClick={handleCopyContent}>
                        <Icon name={copiedPath === activeTab.path ? 'check' : 'copy'} size={13} />
                        <span>{copiedPath === activeTab.path ? '已复制' : '复制'}</span>
                      </Button>
                      {activeDirty && (
                        <Button
                          kind="primary"
                          disabled={savingFile}
                          onClick={() => void handleSaveEditor()}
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
                      onClick={() => void fetchAndOpenFile(activeTab.path, true)}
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
                      onClick={() => void handleDownload(activeTab)}
                    >
                      <Icon name="download" size={13} />
                    </Button>
                  </Tooltip>
                </div>
              </div>

              {/* File Body: Syntax-Highlighted Source / Editor / Image Preview / Binary Fallback */}
              <div className="min-h-0 flex-1 overflow-auto">
                {activeTab.imageMime && (!activeTab.isText || activeTab.imageMime === 'image/svg+xml') && paneMode === 'source' ? (
                  <div className="flex h-full min-h-[260px] items-center justify-center bg-surface-recessed/50 p-6">
                    <img
                      src={`data:${activeTab.imageMime};base64,${activeTab.rawBase64}`}
                      alt={activeTab.name}
                      className="max-h-full max-w-full rounded border border-border-seam object-contain shadow-xs"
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
                    <div className="flex h-full flex-col p-3">
                      <Textarea
                        value={activeTab.content}
                        onChange={(e) => {
                          const next = e.target.value;
                          setTabs((prev) =>
                            prev.map((t) => (t.path === activeTab.path ? { ...t, content: next } : t)),
                          );
                        }}
                        onKeyDown={(e) => {
                          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                            e.preventDefault();
                            if (activeDirty && !savingFile) void handleSaveEditor();
                          }
                        }}
                        className="min-h-0 flex-1 resize-none font-mono text-xs leading-6"
                      />
                    </div>
                  )
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-3 p-12 text-center text-xs text-muted-foreground">
                    <Badge tone="neutral">二进制文件</Badge>
                    <p>该文件为二进制格式，暂不支持在线预览或编辑，请直接下载查看。</p>
                    <Button kind="primary" onClick={() => void handleDownload(activeTab)}>
                      <Icon name="download" size={14} />
                      下载文件
                    </Button>
                  </div>
                )}
              </div>
            </Card>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        title={`删除${deleting?.isDir ? '文件夹' : '文件'}：${deleting?.name ?? ''}`}
        description={`将永久删除远程路径「${deleting?.path ?? ''}」，此操作不可撤销。`}
        confirmText="确认删除"
        destructive
        onCancel={() => setDeleting(null)}
        onConfirm={() => void handleDelete()}
      />
      <ConfirmDialog
        open={Boolean(closingTab)}
        title={`关闭未保存文件：${closingTab?.name ?? ''}`}
        description="该文件有未保存的修改，确定放弃修改并关闭标签吗？"
        confirmText="放弃并关闭"
        destructive
        onCancel={() => setClosingTab(null)}
        onConfirm={() => {
          if (closingTab) forceCloseTab(closingTab.path);
          setClosingTab(null);
        }}
      />
    </div>
  );
}
