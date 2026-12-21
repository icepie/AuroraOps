/* RDev-inspired GetBB remote file manager workspace wired to /admin/opsDevice/files/*. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Device } from '../../api/contracts';
import { createApiClient } from '../../api/client';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Empty,
  Feedback,
  Icon,
  Input,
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

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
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

  const [openFile, setOpenFile] = useState<ReadResp | null>(null);
  const [editorText, setEditorText] = useState('');
  const [editorDirty, setEditorDirty] = useState(false);
  const [savingFile, setSavingFile] = useState(false);

  const [newDirOpen, setNewDirOpen] = useState(false);
  const [newDirName, setNewDirName] = useState('');
  const [deleting, setDeleting] = useState<RemoteFileEntry | null>(null);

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
    setOpenFile(null);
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

  const handleOpenFile = useCallback(
    async (entry: RemoteFileEntry) => {
      if (entry.isDir) {
        void loadDir(entry.path);
        return;
      }
      try {
        const res = await request()<ReadResp>('/opsDevice/files/read', {
          token,
          query: { id: String(device.id), path: entry.path },
        });
        setOpenFile(res);
        if (res.isText) {
          setEditorText(new TextDecoder().decode(b64ToBytes(res.data)));
        } else {
          setEditorText('');
        }
        setEditorDirty(false);
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '打开文件失败');
      }
    },
    [token, device.id, loadDir],
  );

  const handleDownload = useCallback(
    async (entry: RemoteFileEntry) => {
      try {
        const res = await request()<ReadResp>('/opsDevice/files/read', {
          token,
          query: { id: String(device.id), path: entry.path },
        });
        const bytes = b64ToBytes(res.data);
        const blob = new Blob([bytes.buffer as ArrayBuffer]);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.name || entry.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '下载文件失败');
      }
    },
    [token, device.id],
  );

  const handleSaveEditor = async () => {
    if (!openFile) return;
    setSavingFile(true);
    try {
      const encoded = bytesToB64(new TextEncoder().encode(editorText));
      await request()('/opsDevice/files/write', {
        token,
        method: 'POST',
        body: { deviceId: device.id, path: openFile.path, data: encoded },
      });
      setEditorDirty(false);
      appToast.success(`已保存 ${openFile.name}`);
      void loadDir(cwd);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '保存文件失败');
    } finally {
      setSavingFile(false);
    }
  };

  const handleUpload = async (file: File) => {
    if (file.size > 8 * 1024 * 1024) {
      appToast.warning('单次上传文件暂支持最大 8 MB');
      return;
    }
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const target = joinPath(cwd, file.name, sep);
      await request()('/opsDevice/files/write', {
        token,
        method: 'POST',
        body: { deviceId: device.id, path: target, data: bytesToB64(buf) },
      });
      appToast.success(`已上传 ${file.name}`);
      void loadDir(cwd);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '上传文件失败');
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
      if (openFile?.path === deleting.path) setOpenFile(null);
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
            disabled={!online || loading}
            onClick={() => uploadInputRef.current?.click()}
          >
            <Icon name="export" size={14} />
            上传文件
          </Button>
          <input
            ref={uploadInputRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUpload(f);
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

      {error ? (
        <Feedback title="无法读取远程文件" retry={() => void loadDir(cwd)}>
          {error}
        </Feedback>
      ) : (
        <div
          className={cn(
            'grid gap-4',
            openFile ? 'grid-cols-1 xl:grid-cols-[minmax(0,1fr)_minmax(380px,45%)]' : 'grid-cols-1',
          )}
        >
          <Card className="overflow-hidden">
            <div className="max-h-[60vh] overflow-auto">
              {visibleEntries.length === 0 && !loading ? (
                <div className="p-8">
                  <Empty title="当前目录为空" text={cwd || '暂无文件'} />
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>名称</TableHead>
                      <TableHead className="w-28 text-right">大小</TableHead>
                      <TableHead className="hidden w-44 md:table-cell">修改时间</TableHead>
                      <TableHead className="w-32 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleEntries.map((entry) => (
                      <TableRow
                        key={entry.path}
                        className={cn(openFile?.path === entry.path && 'bg-state-active/50')}
                      >
                        <TableCell>
                          <button
                            type="button"
                            onClick={() => void handleOpenFile(entry)}
                            className="flex min-w-0 cursor-pointer items-center gap-2 text-left text-xs font-medium text-foreground hover:underline"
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
                        <TableCell className="hidden font-mono text-xs tabular-nums text-muted-foreground md:table-cell">
                          {entry.modTime.replace('T', ' ').replace('Z', '')}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center gap-1">
                            {!entry.isDir && (
                              <Tooltip label="下载">
                                <Button
                                  kind="quiet"
                                  size="icon"
                                  aria-label={`下载 ${entry.name}`}
                                  onClick={() => void handleDownload(entry)}
                                >
                                  <Icon name="download" size={13} />
                                </Button>
                              </Tooltip>
                            )}
                            <Tooltip label="删除">
                              <Button
                                kind="quiet"
                                size="icon"
                                aria-label={`删除 ${entry.name}`}
                                onClick={() => setDeleting(entry)}
                              >
                                <Icon name="delete" size={13} />
                              </Button>
                            </Tooltip>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </Card>

          {openFile && (
            <Card className="flex flex-col overflow-hidden">
              <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 border-b border-border-seam py-2.5">
                <div className="min-w-0">
                  <CardTitle className="truncate text-sm">{openFile.name}</CardTitle>
                  <div className="truncate font-mono text-2xs text-muted-foreground">
                    {openFile.path} · {formatBytes(openFile.size)}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {openFile.isText && (
                    <Button
                      kind="primary"
                      disabled={!editorDirty || savingFile}
                      onClick={() => void handleSaveEditor()}
                    >
                      {savingFile ? '保存中…' : '保存'}
                    </Button>
                  )}
                  <Button kind="quiet" size="icon" aria-label="关闭预览" onClick={() => setOpenFile(null)}>
                    <Icon name="close" size={14} />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="flex-1 p-3">
                {openFile.isText ? (
                  <Textarea
                    value={editorText}
                    onChange={(e) => {
                      setEditorText(e.target.value);
                      setEditorDirty(true);
                    }}
                    rows={20}
                    className="h-[52vh] font-mono text-xs leading-5"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center gap-3 py-12 text-center text-xs text-muted-foreground">
                    <Badge tone="neutral">二进制文件</Badge>
                    <p>该文件为二进制格式，暂不支持在线文本编辑，请直接下载查看。</p>
                    <Button
                      kind="primary"
                      onClick={() =>
                        void handleDownload({
                          name: openFile.name,
                          path: openFile.path,
                          isDir: false,
                          size: openFile.size,
                          modTime: openFile.modTime,
                          mode: '',
                        })
                      }
                    >
                      <Icon name="download" size={14} />
                      下载文件
                    </Button>
                  </div>
                )}
              </CardContent>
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
    </div>
  );
}
