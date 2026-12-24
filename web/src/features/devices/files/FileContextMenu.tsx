/* Context menu for remote file/folder rows. */
import { Icon } from '../../../components/ui';
import type { RemoteFileEntry } from './types';

interface FileContextMenuProps {
  menu: { x: number; y: number; entry: RemoteFileEntry } | null;
  onClose: () => void;
  onOpen: (entry: RemoteFileEntry) => void;
  onDownload: (entry: RemoteFileEntry) => void;
  onCopyPath: (entry: RemoteFileEntry) => void;
  onRename: (entry: RemoteFileEntry) => void;
  onDelete: (entry: RemoteFileEntry) => void;
}

export function FileContextMenu({
  menu,
  onClose,
  onOpen,
  onDownload,
  onCopyPath,
  onRename,
  onDelete,
}: FileContextMenuProps) {
  if (!menu) return null;
  const { entry } = menu;
  const left = Math.min(menu.x, (typeof window !== 'undefined' ? window.innerWidth : 1024) - 184);
  const top = Math.min(menu.y, (typeof window !== 'undefined' ? window.innerHeight : 768) - 200);

  return (
    <div
      className="fixed inset-0 z-50"
      onClick={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        style={{ left: Math.max(8, left), top: Math.max(8, top) }}
        className="fixed min-w-40 rounded-lg border border-border-seam bg-popover p-1 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpen(entry);
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-state-hover"
        >
          <Icon name={entry.isDir ? 'folder' : 'file'} size={13} />
          <span>{entry.isDir ? '打开目录' : '查看 / 编辑'}</span>
        </button>

        {!entry.isDir && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onDownload(entry);
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-state-hover"
          >
            <Icon name="download" size={13} />
            <span>下载文件</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            onClose();
            onCopyPath(entry);
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-state-hover"
        >
          <Icon name="copy" size={13} />
          <span>复制远程路径</span>
        </button>

        <div className="my-1 h-px bg-border-seam" />

        <button
          type="button"
          onClick={() => {
            onClose();
            onRename(entry);
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-state-hover"
        >
          <Icon name="edit" size={13} />
          <span>重命名</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onClose();
            onDelete(entry);
          }}
          className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-destructive-text hover:bg-surface-destructive"
        >
          <Icon name="delete" size={13} />
          <span>删除</span>
        </button>
      </div>
    </div>
  );
}
