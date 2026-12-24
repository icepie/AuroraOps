/* Modular remote file manager: breadcrumb navigation, history, sorting, batch ops, drag-drop upload, draggable split pane, and multi-tab syntax-highlighted preview/editor. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Device } from '../../api/contracts';
import { createApiClient } from '../../api/client';
import { Button, Card, CardContent, Feedback, Input, appToast, cn } from '../../components/ui';
import { ConfirmDialog } from '../../components/patterns';
import { useSession } from '../../state/session';
import { detectImageMime } from './code-highlight';
import {
  b64ToBytes,
  bytesToB64,
  isHiddenEntry,
  joinPath,
  sortEntries,
  type FilePaneMode,
  type FileSortDir,
  type FileSortField,
  type ListResp,
  type OpenFileTab,
  type ReadResp,
  type RemoteFileEntry,
  type UploadProgressState,
} from './files/types';
import { FilePathBar } from './files/FilePathBar';
import { FileEntryList } from './files/FileEntryList';
import { FileContextMenu } from './files/FileContextMenu';
import { FilePreviewPane } from './files/FilePreviewPane';

const request = () => createApiClient(window.location.href);

export function FilesWorkspace({
  device,
  online,
  compact = false,
}: {
  device: Device;
  online: boolean;
  compact?: boolean;
}) {
  const { session } = useSession();
  const token = session?.token ?? '';
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);

  const [sep, setSep] = useState('/');
  const [homePath, setHomePath] = useState('');
  const [cwd, setCwd] = useState('');
  const [parent, setParent] = useState('');
  const [entries, setEntries] = useState<RemoteFileEntry[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);

  const [filter, setFilter] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [sortField, setSortField] = useState<FileSortField>('name');
  const [sortDir, setSortDir] = useState<FileSortDir>('asc');
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());

  const [loading, setLoading] = useState(false);
  const [openingPath, setOpeningPath] = useState('');
  const [error, setError] = useState('');

  const [tabs, setTabs] = useState<OpenFileTab[]>([]);
  const [activePath, setActivePath] = useState('');
  const [paneMode, setPaneMode] = useState<FilePaneMode>('source');
  const [compactView, setCompactView] = useState<'list' | 'preview'>('list');
  const [splitPercent, setSplitPercent] = useState(38);
  const [draggingSplit, setDraggingSplit] = useState(false);

  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [savingFile, setSavingFile] = useState(false);
  const [reloadingFile, setReloadingFile] = useState(false);
  const [copiedPath, setCopiedPath] = useState('');

  const [inlineAction, setInlineAction] = useState<
    | { kind: 'mkdir'; value: string }
    | { kind: 'newfile'; value: string }
    | { kind: 'rename'; target: RemoteFileEntry; value: string }
    | null
  >(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    entry: RemoteFileEntry;
  } | null>(null);

  const [deletingEntries, setDeletingEntries] = useState<RemoteFileEntry[] | null>(null);
  const [closingTab, setClosingTab] = useState<OpenFileTab | null>(null);

  const activeTab = useMemo(
    () => tabs.find((t) => t.path === activePath) ?? null,
    [tabs, activePath],
  );

  const loadDir = useCallback(
    async (targetPath: string, pushHistory = true) => {
      if (!token || !device.id) return;
      setLoading(true);
      setError('');
      try {
        const res = await request()<ListResp>('/opsDevice/files/list', {
          token,
          query: { id: String(device.id), path: targetPath },
        });
        setCwd(res.path);
        setParent(res.parent || '');
        setEntries(Array.isArray(res.entries) ? res.entries : []);
        setSelectedPaths(new Set());
        if (pushHistory) {
          setHistory((prev) => {
            const sliced = prev.slice(0, historyIdx + 1);
            if (sliced[sliced.length - 1] === res.path) return sliced;
            return [...sliced, res.path];
          });
          setHistoryIdx((idx) => idx + 1);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '读取远程目录失败');
      } finally {
        setLoading(false);
      }
    },
    [token, device.id, historyIdx],
  );

  // Initialize home directory on device change
  useEffect(() => {
    setEntries([]);
    setTabs([]);
    setActivePath('');
    setPaneMode('source');
    setCompactView('list');
    setHistory([]);
    setHistoryIdx(-1);
    setSelectedPaths(new Set());
    setInlineAction(null);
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
        const resolvedHome = res.home || '/';
        setSep(res.separator || '/');
        setHomePath(resolvedHome);
        setHistory([resolvedHome]);
        setHistoryIdx(0);
        void loadDir(resolvedHome, false);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, device.id]);

  // Draggable split pane pointer tracking
  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const box = splitContainerRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0) return;
      const pct = ((e.clientX - box.left) / box.width) * 100;
      setSplitPercent(Math.min(65, Math.max(24, Math.round(pct))));
    };
    const onUp = () => setDraggingSplit(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingSplit]);

  const handleBack = () => {
    if (historyIdx <= 0) return;
    const nextIdx = historyIdx - 1;
    setHistoryIdx(nextIdx);
    void loadDir(history[nextIdx], false);
  };

  const handleForward = () => {
    if (historyIdx >= history.length - 1) return;
    const nextIdx = historyIdx + 1;
    setHistoryIdx(nextIdx);
    void loadDir(history[nextIdx], false);
  };

  const fetchAndOpenFile = useCallback(
    async (filePath: string, forceReload = false, initialMode: FilePaneMode = 'source') => {
      if (!token || !device.id) return;
      if (!forceReload && tabs.some((t) => t.path === filePath)) {
        setActivePath(filePath);
        if (compact) setCompactView('preview');
        return;
      }
      if (forceReload) setReloadingFile(true);
      else setOpeningPath(filePath);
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
        if (!forceReload) setPaneMode(initialMode);
        if (compact) setCompactView('preview');
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '打开文件失败');
      } finally {
        setOpeningPath('');
        if (forceReload) setReloadingFile(false);
      }
    },
    [token, device.id, tabs, compact],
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
        if (!fallback) setCompactView('list');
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

  const closeAllTabs = () => {
    const dirty = tabs.find((t) => t.isText && t.content !== t.savedContent);
    if (dirty) {
      setClosingTab(dirty);
      return;
    }
    setTabs([]);
    setActivePath('');
    setCompactView('list');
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

  const handleBatchDownload = async () => {
    const targets = entries.filter((e) => !e.isDir && selectedPaths.has(e.path));
    for (const item of targets) {
      await handleDownload(item);
    }
  };

  const handleCopyPath = (path: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(path).then(() => {
      appToast.success('已复制远程路径');
    });
  };

  const handleSaveEditor = useCallback(async () => {
    if (!activeTab || !activeTab.isText) return;
    setSavingFile(true);
    try {
      const bytes = new TextEncoder().encode(activeTab.content);
      await request()('/opsDevice/files/write', {
        token,
        method: 'POST',
        body: { deviceId: device.id, path: activeTab.path, data: bytesToB64(bytes) },
      });
      setTabs((prev) =>
        prev.map((t) =>
          t.path === activeTab.path
            ? { ...t, savedContent: t.content, size: bytes.length, rawBase64: bytesToB64(bytes) }
            : t,
        ),
      );
      appToast.success(`已保存 ${activeTab.name}`);
      void loadDir(cwd, false);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '保存文件失败');
    } finally {
      setSavingFile(false);
    }
  }, [activeTab, token, device.id, cwd, loadDir]);

  const handleCopyContent = () => {
    if (!activeTab || !activeTab.isText || typeof navigator === 'undefined' || !navigator.clipboard)
      return;
    void navigator.clipboard.writeText(activeTab.content).then(() => {
      setCopiedPath(activeTab.path);
      appToast.success('已复制文件内容到剪贴板');
      window.setTimeout(() => setCopiedPath((cur) => (cur === activeTab.path ? '' : cur)), 1500);
    });
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    let okCount = 0;
    let doneCount = 0;
    setUploadProgress({ total: files.length, completed: 0, currentName: files[0].name });
    try {
      for (const file of files) {
        setUploadProgress({ total: files.length, completed: doneCount, currentName: file.name });
        if (file.size > 8 * 1024 * 1024) {
          appToast.warning(`${file.name} 超过单次上传 8 MB 上限，已跳过`);
          doneCount += 1;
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
        doneCount += 1;
        setUploadProgress({ total: files.length, completed: doneCount, currentName: file.name });
      }
      if (okCount > 0) {
        appToast.success(okCount === 1 ? `已上传 ${files[0].name}` : `已上传 ${okCount} 个文件`);
        void loadDir(cwd, false);
      }
    } finally {
      setUploadProgress(null);
    }
  };

  const handleInlineSubmit = async () => {
    if (!inlineAction) return;
    const name = inlineAction.value.trim();
    if (!name) {
      setInlineAction(null);
      return;
    }

    if (inlineAction.kind === 'mkdir') {
      try {
        await request()('/opsDevice/files/mkdir', {
          token,
          method: 'POST',
          body: { deviceId: device.id, path: joinPath(cwd, name, sep) },
        });
        setInlineAction(null);
        appToast.success(`已创建文件夹 ${name}`);
        void loadDir(cwd, false);
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '创建文件夹失败');
      }
      return;
    }

    if (inlineAction.kind === 'newfile') {
      const targetPath = joinPath(cwd, name, sep);
      try {
        await request()('/opsDevice/files/write', {
          token,
          method: 'POST',
          body: { deviceId: device.id, path: targetPath, data: '' },
        });
        setInlineAction(null);
        appToast.success(`已创建文件 ${name}`);
        await loadDir(cwd, false);
        void fetchAndOpenFile(targetPath, true, 'edit');
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '创建文件失败');
      }
      return;
    }

    if (inlineAction.kind === 'rename') {
      const { target } = inlineAction;
      if (name === target.name) {
        setInlineAction(null);
        return;
      }
      const dirPart = target.path.slice(0, target.path.length - target.name.length);
      const toPath = `${dirPart}${name}`;
      try {
        await request()('/opsDevice/files/rename', {
          token,
          method: 'POST',
          body: { deviceId: device.id, from: target.path, to: toPath },
        });
        setTabs((prev) =>
          prev.map((t) => (t.path === target.path ? { ...t, path: toPath, name } : t)),
        );
        if (activePath === target.path) setActivePath(toPath);
        appToast.success(`已重命名为 ${name}`);
        setInlineAction(null);
        void loadDir(cwd, false);
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '重命名失败');
      }
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingEntries || deletingEntries.length === 0) return;
    let okCount = 0;
    for (const item of deletingEntries) {
      try {
        await request()('/opsDevice/files/delete', {
          token,
          method: 'POST',
          body: { deviceId: device.id, path: item.path },
        });
        forceCloseTab(item.path);
        okCount += 1;
      } catch (err) {
        appToast.error(`删除 ${item.name} 失败：${err instanceof Error ? err.message : '未知错误'}`);
      }
    }
    setDeletingEntries(null);
    setSelectedPaths(new Set());
    if (okCount > 0) {
      appToast.success(okCount === 1 ? '已删除' : `已删除 ${okCount} 项`);
      void loadDir(cwd, false);
    }
  };

  const hiddenCount = useMemo(() => entries.filter((e) => isHiddenEntry(e.name)).length, [entries]);

  const visibleEntries = useMemo(() => {
    const q = filter.trim().toLocaleLowerCase();
    const filtered = entries.filter((e) => {
      if (!showHidden && isHiddenEntry(e.name)) return false;
      if (q && !e.name.toLocaleLowerCase().includes(q)) return false;
      return true;
    });
    return sortEntries(filtered, sortField, sortDir);
  }, [entries, filter, showHidden, sortField, sortDir]);

  const handleToggleSort = (field: FileSortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'name' ? 'asc' : 'desc');
    }
  };

  const handleToggleSelect = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    const allSelected = visibleEntries.length > 0 && visibleEntries.every((e) => selectedPaths.has(e.path));
    if (allSelected) {
      setSelectedPaths(new Set());
    } else {
      setSelectedPaths(new Set(visibleEntries.map((e) => e.path)));
    }
  };

  const hasTabs = tabs.length > 0 && Boolean(activeTab);

  return (
    <div
      className={cn(
        'flex flex-col gap-3',
        compact ? 'h-full min-h-[420px]' : 'h-[calc(100vh-11.5rem)] min-h-[540px]',
      )}
      data-files-workspace=""
    >
      <FilePathBar
        cwd={cwd}
        sep={sep}
        homePath={homePath}
        parent={parent}
        canBack={historyIdx > 0}
        canForward={historyIdx >= 0 && historyIdx < history.length - 1}
        filter={filter}
        showHidden={showHidden}
        hiddenCount={hiddenCount}
        loading={loading}
        online={online}
        uploadProgress={uploadProgress}
        compact={compact}
        onNavigate={(p) => void loadDir(p)}
        onBack={handleBack}
        onForward={handleForward}
        onFilterChange={setFilter}
        onToggleHidden={() => setShowHidden((v) => !v)}
        onOpenNewDir={() => setInlineAction({ kind: 'mkdir', value: '' })}
        onOpenNewFile={() => setInlineAction({ kind: 'newfile', value: '' })}
        onTriggerUpload={() => uploadInputRef.current?.click()}
        onRefresh={() => void loadDir(cwd, false)}
      />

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

      {/* Inline Action Strip (New Folder / New File / Rename) */}
      {inlineAction && (
        <Card className="shrink-0">
          <CardContent className="flex flex-wrap items-center gap-2 p-2.5">
            <span className="text-xs font-medium text-muted-foreground">
              {inlineAction.kind === 'mkdir'
                ? '新建目录：'
                : inlineAction.kind === 'newfile'
                  ? '新建文件：'
                  : `重命名「${inlineAction.target.name}」为：`}
            </span>
            <Input
              autoFocus
              value={inlineAction.value}
              onChange={(e) => setInlineAction({ ...inlineAction, value: e.target.value })}
              placeholder={
                inlineAction.kind === 'mkdir'
                  ? '输入文件夹名称…'
                  : inlineAction.kind === 'newfile'
                    ? '输入文件名（如 config.yaml）…'
                    : '输入新名称…'
              }
              className="h-8 max-w-xs font-mono text-xs"
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleInlineSubmit();
                if (e.key === 'Escape') setInlineAction(null);
              }}
            />
            <Button kind="primary" onClick={() => void handleInlineSubmit()}>
              {inlineAction.kind === 'rename' ? '确认' : '创建'}
            </Button>
            <Button kind="quiet" onClick={() => setInlineAction(null)}>
              取消
            </Button>
          </CardContent>
        </Card>
      )}

      <FileContextMenu
        menu={contextMenu}
        onClose={() => setContextMenu(null)}
        onOpen={handleOpenEntry}
        onDownload={(entry) => void handleDownload(entry)}
        onCopyPath={(entry) => handleCopyPath(entry.path)}
        onRename={(entry) => setInlineAction({ kind: 'rename', target: entry, value: entry.name })}
        onDelete={(entry) => setDeletingEntries([entry])}
      />

      {error ? (
        <Feedback title="无法读取远程文件" retry={() => void loadDir(cwd, false)}>
          {error}
        </Feedback>
      ) : compact ? (
        /* Compact mode (Agent right panel): clean toggle between Directory List and File Preview */
        <div className="flex min-h-0 flex-1 flex-col">
          {compactView === 'preview' && activeTab ? (
            <FilePreviewPane
              tabs={tabs}
              activeTab={activeTab}
              paneMode={paneMode}
              online={online}
              savingFile={savingFile}
              reloadingFile={reloadingFile}
              copiedPath={copiedPath}
              compact
              onSelectTab={setActivePath}
              onCloseTab={closeTab}
              onCloseAllTabs={closeAllTabs}
              onPaneModeChange={setPaneMode}
              onEditContent={(path, next) =>
                setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, content: next } : t)))
              }
              onSave={() => void handleSaveEditor()}
              onReload={(path) => void fetchAndOpenFile(path, true)}
              onDownload={(tab) => void handleDownload(tab)}
              onCopyContent={handleCopyContent}
              onCopyPath={handleCopyPath}
              onBackToList={() => setCompactView('list')}
            />
          ) : (
            <FileEntryList
              cwd={cwd}
              entries={visibleEntries}
              loading={loading}
              online={online}
              activePath={activePath}
              openingPath={openingPath}
              hasOpenTabs={hasTabs}
              compact
              sortField={sortField}
              sortDir={sortDir}
              selectedPaths={selectedPaths}
              onToggleSort={handleToggleSort}
              onToggleSelect={handleToggleSelect}
              onToggleSelectAll={handleToggleSelectAll}
              onClearSelection={() => setSelectedPaths(new Set())}
              onBatchDelete={() =>
                setDeletingEntries(entries.filter((e) => selectedPaths.has(e.path)))
              }
              onBatchDownload={() => void handleBatchDownload()}
              onOpen={handleOpenEntry}
              onDownload={(entry) => void handleDownload(entry)}
              onRename={(entry) =>
                setInlineAction({ kind: 'rename', target: entry, value: entry.name })
              }
              onDelete={(entry) => setDeletingEntries([entry])}
              onContextMenu={(x, y, entry) => setContextMenu({ x, y, entry })}
              onDropFiles={(files) => void handleUploadFiles(files)}
            />
          )}
        </div>
      ) : (
        /* Full workspace: Resizable Split Pane when tabs are open */
        <div
          ref={splitContainerRef}
          className={cn(
            'flex min-h-0 flex-1 flex-col gap-3 xl:flex-row xl:gap-0',
            draggingSplit && 'select-none',
          )}
        >
          <div
            className="flex min-h-0 min-w-0 flex-col"
            style={hasTabs ? { flex: `0 0 ${splitPercent}%` } : { flex: '1 1 100%' }}
          >
            <FileEntryList
              cwd={cwd}
              entries={visibleEntries}
              loading={loading}
              online={online}
              activePath={activePath}
              openingPath={openingPath}
              hasOpenTabs={hasTabs}
              sortField={sortField}
              sortDir={sortDir}
              selectedPaths={selectedPaths}
              onToggleSort={handleToggleSort}
              onToggleSelect={handleToggleSelect}
              onToggleSelectAll={handleToggleSelectAll}
              onClearSelection={() => setSelectedPaths(new Set())}
              onBatchDelete={() =>
                setDeletingEntries(entries.filter((e) => selectedPaths.has(e.path)))
              }
              onBatchDownload={() => void handleBatchDownload()}
              onOpen={handleOpenEntry}
              onDownload={(entry) => void handleDownload(entry)}
              onRename={(entry) =>
                setInlineAction({ kind: 'rename', target: entry, value: entry.name })
              }
              onDelete={(entry) => setDeletingEntries([entry])}
              onContextMenu={(x, y, entry) => setContextMenu({ x, y, entry })}
              onDropFiles={(files) => void handleUploadFiles(files)}
            />
          </div>

          {hasTabs && activeTab && (
            <>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="调整目录与预览区宽度"
                onPointerDown={(e) => {
                  e.preventDefault();
                  setDraggingSplit(true);
                }}
                onDoubleClick={() => setSplitPercent(38)}
                className="group hidden w-3 shrink-0 cursor-col-resize items-center justify-center xl:flex"
              >
                <span
                  className={cn(
                    'h-12 w-1 rounded-full transition-colors',
                    draggingSplit
                      ? 'bg-primary'
                      : 'bg-border-seam group-hover:bg-muted-foreground/60',
                  )}
                />
              </div>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <FilePreviewPane
                  tabs={tabs}
                  activeTab={activeTab}
                  paneMode={paneMode}
                  online={online}
                  savingFile={savingFile}
                  reloadingFile={reloadingFile}
                  copiedPath={copiedPath}
                  onSelectTab={setActivePath}
                  onCloseTab={closeTab}
                  onCloseAllTabs={closeAllTabs}
                  onPaneModeChange={setPaneMode}
                  onEditContent={(path, next) =>
                    setTabs((prev) =>
                      prev.map((t) => (t.path === path ? { ...t, content: next } : t)),
                    )
                  }
                  onSave={() => void handleSaveEditor()}
                  onReload={(path) => void fetchAndOpenFile(path, true)}
                  onDownload={(tab) => void handleDownload(tab)}
                  onCopyContent={handleCopyContent}
                  onCopyPath={handleCopyPath}
                />
              </div>
            </>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deletingEntries && deletingEntries.length > 0)}
        title={
          deletingEntries && deletingEntries.length > 1
            ? `批量删除 ${deletingEntries.length} 个项目`
            : `删除${deletingEntries?.[0]?.isDir ? '文件夹' : '文件'}：${deletingEntries?.[0]?.name ?? ''}`
        }
        description={
          deletingEntries && deletingEntries.length > 1
            ? `将永久删除选中的 ${deletingEntries.length} 个远程文件/文件夹，此操作不可撤销。`
            : `将永久删除远程路径「${deletingEntries?.[0]?.path ?? ''}」，此操作不可撤销。`
        }
        confirmText="确认删除"
        destructive
        onCancel={() => setDeletingEntries(null)}
        onConfirm={() => void handleConfirmDelete()}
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
