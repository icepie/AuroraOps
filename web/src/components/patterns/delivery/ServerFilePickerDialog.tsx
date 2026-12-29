import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { createApiClient } from '../../../api/client';
import { Button, Empty, Icon, PendingRows } from '../../ui';
import { FormDialog } from '../FormDialog';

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

export interface ServerFilePickerDialogProps {
  token: string;
  title?: string;
  initialPath?: string;
  onClose(): void;
  onSelect(entry: ServerFileEntry): void;
}

export function ServerFilePickerDialog({
  token,
  title = '从服务端文件库选择',
  initialPath = '',
  onClose,
  onSelect,
}: ServerFilePickerDialogProps) {
  const [curPath, setCurPath] = useState(initialPath);

  const listQ = useQuery({
    queryKey: ['server-files', 'picker', curPath],
    queryFn: ({ signal }) =>
      createApiClient(window.location.href)<ListResponse>(
        `/serverFiles/list?path=${encodeURIComponent(curPath)}`,
        { token, signal },
      ),
    enabled: Boolean(token),
  });

  const breadcrumbs = useMemo(() => {
    if (!curPath) return [];
    const parts = curPath.split('/').filter(Boolean);
    return parts.map((part, i) => ({
      label: part,
      path: parts.slice(0, i + 1).join('/'),
    }));
  }, [curPath]);

  const entries = listQ.data?.list ?? [];

  return (
    <FormDialog
      title={title}
      caption={
        listQ.data?.storage
          ? listQ.data.storage.driver === 's3'
            ? `S3 / MinIO / RustFS (${listQ.data.storage.bucket})`
            : `本地目录 (${listQ.data.storage.location})`
          : undefined
      }
      onClose={onClose}
    >
      <div className="space-y-3 px-5 py-4">
        <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border-seam bg-surface-recessed px-2.5 py-1.5 text-xs">
          <button
            type="button"
            onClick={() => setCurPath('')}
            className="cursor-pointer font-medium text-foreground hover:text-primary"
          >
            根目录
          </button>
          {breadcrumbs.map((b) => (
            <span key={b.path} className="flex items-center gap-1 text-muted-foreground">
              <span>/</span>
              <button
                type="button"
                onClick={() => setCurPath(b.path)}
                className="cursor-pointer text-foreground hover:text-primary"
              >
                {b.label}
              </button>
            </span>
          ))}
        </div>

        <div className="max-h-72 overflow-y-auto rounded-md border border-border-seam">
          {listQ.isPending ? (
            <div className="p-3">
              <PendingRows label="正在加载服务端文件" />
            </div>
          ) : entries.length === 0 ? (
            <div className="p-4">
              <Empty title="当前目录为空" text="可先在「服务端文件」页面上传文件。" />
            </div>
          ) : (
            <div className="divide-y divide-border-seam">
              {entries.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => {
                    if (entry.isDir) {
                      setCurPath(entry.path);
                    } else {
                      onSelect(entry);
                    }
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-state-hover"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon
                      name={entry.isDir ? 'folder' : 'file'}
                      size={14}
                      className={entry.isDir ? 'text-primary' : 'text-muted-foreground'}
                    />
                    <span className="truncate font-medium text-foreground">{entry.name}</span>
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {entry.isDir ? '打开' : '选择'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <Button kind="secondary" onClick={onClose}>
            取消
          </Button>
        </div>
      </div>
    </FormDialog>
  );
}
