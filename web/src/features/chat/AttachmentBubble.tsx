import { useEffect, useState } from 'react';
import { ImagePreview } from '../../components/rich/image-preview';
import { Button, Icon, appToast } from '../../components/ui';
import { formatBytes } from '../../lib/format';
import { fetchAttachmentBlob, type ChatAttachment } from './api';

export interface AttachmentBubbleProps {
  token: string;
  att: ChatAttachment;
}

export function AttachmentBubble({ token, att }: AttachmentBubbleProps) {
  const [thumbUrl, setThumbUrl] = useState('');
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!att.isImage || !token) return;
    let alive = true;
    let objectUrl = '';
    void fetchAttachmentBlob(token, att.adminUrl)
      .then((blob) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setThumbUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [att.adminUrl, att.isImage, token]);

  async function handleDownload() {
    setDownloading(true);
    try {
      const blob = await fetchAttachmentBlob(token, att.adminUrl, true);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = att.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '下载失败');
    } finally {
      setDownloading(false);
    }
  }

  if (att.isImage) {
    return (
      <div className="mt-1.5 space-y-1">
        {thumbUrl ? (
          <ImagePreview
            src={thumbUrl}
            name={att.fileName}
            sent
            className="max-h-52 max-w-[260px]"
          />
        ) : (
          <div className="flex h-24 w-40 items-center justify-center rounded-lg border border-border-seam bg-surface-recessed text-xs text-muted-foreground">
            加载图片中…
          </div>
        )}
        <div className="flex items-center justify-between gap-2 text-[11px] opacity-75">
          <span className="truncate">{att.fileName}</span>
          <button
            type="button"
            onClick={() => void handleDownload()}
            className="cursor-pointer underline hover:opacity-100"
          >
            下载
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-1.5 flex items-center justify-between gap-3 rounded-lg border border-border-seam bg-card/80 px-3 py-2 text-foreground">
      <div className="flex min-w-0 items-center gap-2">
        <Icon name="file" size={16} className="shrink-0 text-primary" />
        <div className="min-w-0">
          <div className="truncate text-xs font-medium">{att.fileName}</div>
          <div className="text-[11px] text-muted-foreground">{formatBytes(att.sizeBytes)}</div>
        </div>
      </div>
      <Button kind="quiet" disabled={downloading} onClick={() => void handleDownload()}>
        <Icon name="download" size={13} />
        下载
      </Button>
    </div>
  );
}
