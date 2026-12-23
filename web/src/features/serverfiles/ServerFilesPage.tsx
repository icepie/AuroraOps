import { useMemo, useRef, useState, type DragEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';
import { ConfirmDialog, PageContent, PageHeader, PageShell, SearchField } from '../../components/patterns';
import {
  appToast,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  Empty,
  Icon,
  Input,
  PendingRows,
} from '../../components/ui';
import { AdminDialog, FormActions } from '../admin/AdminDialog';
import { useSession } from '../../state/session';

export interface ServerStorageInfo {
  driver: 'local' | 's3';
  location: string;
  endpoint?: string;
  bucket?: string;
  prefix?: string;
}

export interface ServerFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modTime: string;
  mimeType?: string;
}

interface ListResponse {
  path: string;
  storage: ServerStorageInfo;
  list: ServerFileEntry[];
}

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function api() {
  return createApiClient(window.location.href);
}

export function ServerFilesPage() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const queryClient = useQueryClient();

  const [curPath, setCurPath] = useState('');
  const [search, setSearch] = useState('');
  const [dragging, setDragging] = useState(false);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [newDirName, setNewDirName] = useState('');
  const [renaming, setRenaming] = useState<ServerFileEntry | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleting, setDeleting] = useState<ServerFileEntry | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const listQ = useQuery({
    queryKey: ['server-files', curPath],
    queryFn: ({ signal }) =>
      api()<ListResponse>(`/serverFiles/list?path=${encodeURIComponent(curPath)}`, {
        token,
        signal,
      }),
    enabled: Boolean(token),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['server-files'] });

  const uploadMutation = useMutation({
    mutationFn: async (files: File[]) => {
      for (const file of files) {
        const form = new FormData();
        form.set('path', curPath);
        form.set('file', file);
        const res = await fetch('/admin/serverFiles/upload', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: form,
          credentials: 'same-origin',
        });
        const json = (await res.json()) as { code: number; message?: string };
        if (!res.ok || json.code !== 0) {
          throw new Error(json.message || `上传 ${file.name} 失败`);
        }
      }
      return files.length;
    },
    onSuccess: async (count) => {
      appToast.success(`已上传 ${count} 个文件到服务端文件库`);
      await refresh();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '上传失败'),
  });

  const mkdirMutation = useMutation({
    mutationFn: async (name: string) => {
      const trimmed = name.trim().replace(/^\/+|\/+$/g, '');
      if (!trimmed) throw new Error('请输入文件夹名称');
      const full = curPath ? `${curPath}/${trimmed}` : trimmed;
      await api()('/serverFiles/mkdir', { method: 'POST', token, body: { path: full } });
      return trimmed;
    },
    onSuccess: async (name) => {
      appToast.success(`已创建文件夹「${name}」`);
      setMkdirOpen(false);
      setNewDirName('');
      await refresh();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '创建文件夹失败'),
  });

  const renameMutation = useMutation({
    mutationFn: async () => {
      if (!renaming) return;
      const next = renameValue.trim().replace(/^\/+|\/+$/g, '');
      if (!next) throw new Error('名称不能为空');
      const parent = renaming.path.includes('/')
        ? renaming.path.slice(0, renaming.path.lastIndexOf('/'))
        : '';
      const newPath = parent ? `${parent}/${next}` : next;
      await api()('/serverFiles/rename', {
        method: 'POST',
        token,
        body: { oldPath: renaming.path, newPath },
      });
    },
    onSuccess: async () => {
      appToast.success('已重命名');
      setRenaming(null);
      await refresh();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '重命名失败'),
  });

  const deleteMutation = useMutation({
    mutationFn: async (entry: ServerFileEntry) => {
      await api()('/serverFiles/delete', {
        method: 'POST',
        token,
        body: { path: entry.path },
      });
    },
    onSuccess: async () => {
      appToast.success('已删除');
      setDeleting(null);
      await refresh();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '删除失败'),
  });

  const addToSoftwareMutation = useMutation({
    mutationFn: async (entry: ServerFileEntry) =>
      api()('/opsSoftware/packages/from-server-file', {
        method: 'POST',
        token,
        body: { serverFilePath: entry.path, name: entry.name },
      }),
    onSuccess: async (_, entry) => {
      appToast.success(`已将「${entry.name}」加入软件下发库`);
      await queryClient.invalidateQueries({ queryKey: ['software-packages'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '加入软件下发库失败'),
  });

  const downloadFile = async (entry: ServerFileEntry) => {
    try {
      const res = await fetch(
        `/admin/serverFiles/download?path=${encodeURIComponent(entry.path)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          credentials: 'same-origin',
        },
      );
      if (!res.ok) throw new Error('下载失败');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = entry.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '下载失败');
    }
  };

  const breadcrumbs = useMemo(() => {
    if (!curPath) return [];
    const parts = curPath.split('/').filter(Boolean);
    return parts.map((part, i) => ({
      label: part,
      path: parts.slice(0, i + 1).join('/'),
    }));
  }, [curPath]);

  const entries = useMemo(() => {
    const raw = listQ.data?.list ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return raw;
    return raw.filter((e) => e.name.toLowerCase().includes(q));
  }, [listQ.data?.list, search]);

  const storage = listQ.data?.storage;

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0 && token) {
      uploadMutation.mutate(files);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="服务端文件管理"
        subtitle="集中管理服务端软件包、脚本与待挂载文件，兼容本地目录与 S3 / MinIO / RustFS 对象存储。"
        badge={
          storage ? (
            <Badge pill tone={storage.driver === 's3' ? 'info' : 'neutral'}>
              {storage.driver === 's3'
                ? `S3 / MinIO / RustFS · ${storage.bucket}`
                : `本地目录 · ${storage.location}`}
            </Badge>
          ) : undefined
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button kind="secondary" onClick={() => setMkdirOpen(true)}>
              <Icon name="folder" size={14} />
              <span>新建文件夹</span>
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                if (files.length > 0) uploadMutation.mutate(files);
                e.currentTarget.value = '';
              }}
            />
            <Button
              kind="primary"
              disabled={uploadMutation.isPending}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="plus" size={14} />
              <span>{uploadMutation.isPending ? '上传中…' : '上传文件'}</span>
            </Button>
          </div>
        }
      />

      <PageContent size="wide" className="space-y-4">
        <Card
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDragging(false);
            }
          }}
          onDrop={onDrop}
          className={dragging ? 'ring-2 ring-primary' : undefined}
        >
          <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setCurPath('')}
                className="cursor-pointer rounded px-1.5 py-0.5 font-medium text-foreground hover:bg-state-hover"
              >
                根目录
              </button>
              {breadcrumbs.map((b) => (
                <span key={b.path} className="flex items-center gap-1 text-muted-foreground">
                  <span>/</span>
                  <button
                    type="button"
                    onClick={() => setCurPath(b.path)}
                    className="cursor-pointer rounded px-1.5 py-0.5 text-foreground hover:bg-state-hover"
                  >
                    {b.label}
                  </button>
                </span>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <SearchField
                value={search}
                onChange={setSearch}
                onClear={() => setSearch('')}
                placeholder="筛选当前目录文件…"
                ariaLabel="筛选服务端文件"
              />
              <Button
                kind="quiet"
                onClick={() => void listQ.refetch()}
                disabled={listQ.isFetching}
              >
                <Icon name="refresh" size={14} />
              </Button>
            </div>
          </CardHeader>

          <CardContent className="pt-3">
            {listQ.isPending ? (
              <PendingRows label="正在读取服务端文件目录" />
            ) : listQ.isError ? (
              <Empty
                title="读取服务端文件目录失败"
                text={listQ.error instanceof Error ? listQ.error.message : '请检查服务端存储目录配置或稍后重试。'}
              />
            ) : entries.length === 0 ? (
              <Empty
                title={search ? '没有匹配的文件' : '当前目录为空'}
                text="可直接拖拽文件到此处，或点击右上角「上传文件」上传安装包、脚本或共享资产。"
              />
            ) : (
              <div className="divide-y divide-border-seam">
                {entries.map((entry) => (
                  <div
                    key={entry.path}
                    className="flex flex-wrap items-center justify-between gap-3 py-2.5"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <Icon
                        name={entry.isDir ? 'folder' : 'file'}
                        size={16}
                        className={entry.isDir ? 'shrink-0 text-primary' : 'shrink-0 text-muted-foreground'}
                      />
                      <div className="min-w-0 flex-1">
                        {entry.isDir ? (
                          <button
                            type="button"
                            onClick={() => setCurPath(entry.path)}
                            className="cursor-pointer truncate text-sm font-medium text-foreground hover:text-primary hover:underline"
                          >
                            {entry.name}
                          </button>
                        ) : (
                          <p className="truncate text-sm font-medium text-foreground">{entry.name}</p>
                        )}
                        <p className="text-[11px] text-muted-foreground">
                          {entry.isDir ? '文件夹' : formatBytes(entry.size)}
                          {entry.modTime ? ` · ${new Date(entry.modTime).toLocaleString('zh-CN')}` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {!entry.isDir && (
                        <>
                          <Button
                            kind="quiet"
                            className="h-7 px-2 text-xs"
                            disabled={addToSoftwareMutation.isPending}
                            onClick={() => addToSoftwareMutation.mutate(entry)}
                          >
                            <Icon name="download" size={12} />
                            <span>设为下发包</span>
                          </Button>
                          <Button
                            kind="quiet"
                            className="h-7 px-2 text-xs"
                            onClick={() => void downloadFile(entry)}
                          >
                            <span>下载</span>
                          </Button>
                        </>
                      )}
                      <Button
                        kind="quiet"
                        className="h-7 px-2 text-xs"
                        onClick={() => {
                          setRenaming(entry);
                          setRenameValue(entry.name);
                        }}
                      >
                        <span>重命名</span>
                      </Button>
                      <Button
                        kind="quiet"
                        className="h-7 px-2 text-xs text-destructive"
                        onClick={() => setDeleting(entry)}
                      >
                        <Icon name="delete" size={12} />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </PageContent>

      {mkdirOpen && (
        <AdminDialog
          title="新建文件夹"
          caption={curPath ? `当前位置：/${curPath}` : '当前位置：根目录'}
          onClose={() => setMkdirOpen(false)}
          pending={mkdirMutation.isPending}
        >
          <form
            className="admin-editor space-y-4 px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              mkdirMutation.mutate(newDirName);
            }}
          >
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-foreground">文件夹名称或相对路径</label>
              <Input
                data-dialog-focus
                value={newDirName}
                onChange={(e) => setNewDirName(e.target.value)}
                placeholder="例如：installers/windows"
                required
              />
            </div>
            <FormActions
              saving={mkdirMutation.isPending}
              cancel={() => setMkdirOpen(false)}
              text="创建"
              disabled={!newDirName.trim()}
            />
          </form>
        </AdminDialog>
      )}

      {renaming && (
        <AdminDialog
          title={`重命名：${renaming.name}`}
          onClose={() => setRenaming(null)}
          pending={renameMutation.isPending}
        >
          <form
            className="admin-editor space-y-4 px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              renameMutation.mutate();
            }}
          >
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-foreground">新名称</label>
              <Input
                data-dialog-focus
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                required
              />
            </div>
            <FormActions
              saving={renameMutation.isPending}
              cancel={() => setRenaming(null)}
              text="保存"
              disabled={!renameValue.trim() || renameValue.trim() === renaming.name}
            />
          </form>
        </AdminDialog>
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        title={`删除「${deleting?.name ?? ''}」`}
        description="删除后无法恢复，确定继续吗？"
        confirmText="确认删除"
        destructive
        pending={deleteMutation.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) deleteMutation.mutate(deleting);
        }}
      />
    </PageShell>
  );
}
