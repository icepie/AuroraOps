/* Right-panel file preview tab: reads a remote file through the existing
 * /opsDevice/files/read API and renders text (syntax highlighted) or images.
 * Opens from ToolRow path links / transcript file chips. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createApiClient } from '../../../api/client';
import { Button, Feedback, Input, PanelLoadingSkeleton } from '../../../components/ui';
import { useSession } from '../../../state/session';
import { agentT, cn } from './compat';
import { FilePreviewHeader } from './file-preview-header';
import { CsvPreview } from './csv-preview';
import { HtmlFilePreview } from './html-file-preview';
import { PierreFileDiff } from './diff-view';
import { Markdown } from './markdown';
import { DocumentFilePreview } from './document-file-preview';
import { VideoFilePreview } from './video-file-preview';
import { SyntaxCode } from './syntax-code';
import { lineCountOf, revealFileLine } from './file-line-reveal';
import { FileSelectionMenu } from './file-selection-menu';
import { createFileReadCache } from './file-read-cache';

interface ReadResp {
  path: string;
  name: string;
  size: number;
  isText: boolean;
  modTime: string;
  data: string;
}

const request = () => createApiClient(window.location.href);

/* Shared across preview tabs (module scope): keyed by device + path. */
const readCache = createFileReadCache<ReadResp>();

/** Invalidate one cached remote file read (used when Agent writes/edits a file). */
export function invalidateAgentFilePreviewCache(deviceId: number, path: string): void {
  if (!deviceId || !path) return;
  readCache.delete(`${deviceId}:${path}`);
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  ico: 'image/x-icon',
};

const VIDEO_MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
};

const AUDIO_MIME_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
};

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function imageMimeOf(name: string): string | null {
  return IMAGE_MIME_BY_EXT[extOf(name)] ?? null;
}

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/* Numbered source view shared by plain code files and the source side of
 * the markdown/CSV/HTML preview toggle. */
function SourceCodeBlock({
  text,
  ext,
  lineCount,
  wrap,
}: {
  text: string;
  ext: string;
  lineCount: number;
  wrap: boolean;
}) {
  return (
    <div className="flex p-4 font-mono text-xs leading-relaxed">
      {!wrap && lineCount > 0 && (
        <div
          aria-hidden="true"
          className="mr-3 shrink-0 text-right text-subtle-foreground/60 select-none"
        >
          {Array.from({ length: lineCount }, (_, i) => (
            <div key={i} data-line={i + 1} className="leading-relaxed">
              {i + 1}
            </div>
          ))}
        </div>
      )}
      <div
        className={cn('min-w-0 flex-1', wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre')}
      >
        <SyntaxCode code={text} language={ext || null} />
      </div>
    </div>
  );
}

export function AgentFilePreview({
  deviceId,
  path,
  online = true,
  refreshVersion = 0,
  onAddToChat,
}: {
  deviceId: number | null;
  path: string;
  online?: boolean;
  /** External monotonic counter bumped when Agent edits/writes this file. */
  refreshVersion?: number;
  onAddToChat?: (text: string) => void;
}) {
  const { session } = useSession();
  const token = session?.token ?? '';
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [file, setFile] = useState<ReadResp | null>(null);
  const [wrap, setWrap] = useState(false);
  const [jumpLine, setJumpLine] = useState('');
  const [jumpError, setJumpError] = useState('');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<'preview' | 'source'>('preview');

  // A different file always starts on its rendered preview.
  useEffect(() => {
    setViewMode('preview');
    setJumpLine('');
    setJumpError('');
  }, [deviceId, path]);

  useEffect(() => {
    if (!token || !deviceId) {
      setLoading(false);
      setError('暂无可用设备');
      return;
    }
    const cacheKey = `${deviceId}:${path}`;
    if (reloadKey === 0 && refreshVersion === 0) {
      const cached = readCache.get(cacheKey);
      if (cached) {
        setFile(cached);
        setLoading(false);
        setError('');
        return;
      }
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    setFile(null);
    /* Bound the remote read: a hung device request should not spin forever. */
    const controller = new AbortController();
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 30_000);
    request()<ReadResp>('/opsDevice/files/read', {
      token,
      query: { id: String(deviceId), path },
      signal: controller.signal,
    })
      .then((res) => {
        if (cancelled) return;
        readCache.set(cacheKey, res);
        setFile(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(timedOut ? '读取文件超时' : err instanceof Error ? err.message : '读取文件失败');
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [token, deviceId, path, reloadKey, refreshVersion]);

  const imageMime = file ? imageMimeOf(file.name) : null;
  const baseName = path.split(/[\\/]/).filter(Boolean).pop() || path;
  const ext = file ? extOf(file.name) : '';
  const videoMime = VIDEO_MIME_BY_EXT[ext] ?? null;
  const audioMime = AUDIO_MIME_BY_EXT[ext] ?? null;
  const isPdf = ext === 'pdf';
  const dataUrl = file ? `data:${imageMime ?? videoMime ?? audioMime ?? 'application/pdf'};base64,${file.data}` : '';
  const text = useMemo(
    () => (file && file.isText && !imageMime ? decodeBase64Utf8(file.data) : ''),
    [file, imageMime],
  );
  const lineCount = lineCountOf(text);
  const isRichText =
    ext === 'html' || ext === 'htm' || ext === 'csv' || ext === 'md' || ext === 'markdown' ||
    ext === 'diff' || ext === 'patch';
  const codeView = Boolean(file && file.isText && !imageMime && !isRichText);
  /* Markdown (bounded), CSV and HTML keep a rendered preview plus a source view. */
  const hasPreview = Boolean(
    file &&
      file.isText &&
      !imageMime &&
      (ext === 'html' ||
        ext === 'htm' ||
        ext === 'csv' ||
        ((ext === 'md' || ext === 'markdown') && text.length <= 500_000)),
  );
  const showSource = codeView || (hasPreview && viewMode === 'source');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FilePreviewHeader
        path={path}
        name={baseName}
        meta={file ? formatBytes(file.size) : undefined}
        content={file?.isText ? text : null}
        loading={loading}
        connected={online}
        hasPreview={hasPreview}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        wrap={wrap}
        onWrapChange={setWrap}
        onRefresh={() => setReloadKey((k) => k + 1)}
        t={agentT}
      />

      {showSource && lineCount > 20 && (
        <div className="mb-1.5 flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground">
          <span>跳转到行</span>
          <Input
            value={jumpLine}
            inputMode="numeric"
            aria-label="跳转到行"
            placeholder={`1 - ${lineCount}`}
            className="h-6 w-20 px-1.5 text-2xs"
            onChange={(e) => {
              setJumpLine(e.target.value.replace(/[^0-9]/g, ''));
              setJumpError('');
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              const n = Number(jumpLine);
              if (!Number.isInteger(n) || n < 1 || n > lineCount) {
                setJumpError(`请输入 1 - ${lineCount} 之间的行号`);
                return;
              }
              if (wrap) {
                setWrap(false);
                // Wait for the non-wrapped (numbered) view to mount.
                window.setTimeout(() => {
                  if (scrollRef.current) revealFileLine(scrollRef.current, n);
                }, 0);
              } else if (scrollRef.current) {
                revealFileLine(scrollRef.current, n);
              }
            }}
          />
          <Button
            kind="secondary"
            className="h-6 px-2 text-2xs"
            disabled={!jumpLine}
            onClick={() => {
              const n = Number(jumpLine);
              if (!Number.isInteger(n) || n < 1 || n > lineCount) {
                setJumpError(`请输入 1 - ${lineCount} 之间的行号`);
                return;
              }
              if (wrap) setWrap(false);
              window.setTimeout(() => {
                if (scrollRef.current) revealFileLine(scrollRef.current, n);
              }, 0);
            }}
          >
            跳转
          </Button>
          {jumpError && (
            <span role="alert" className="text-destructive-text">
              {jumpError}
            </span>
          )}
        </div>
      )}

      <div
        ref={bodyRef}
        className="relative min-h-0 flex-1 overflow-hidden rounded-lg border border-border bg-card"
      >
        {!online && !file ? (
          <div className="p-4">
            <Feedback title="设备离线">设备当前离线，无法读取文件。</Feedback>
          </div>
        ) : loading ? (
          <PanelLoadingSkeleton compact label="正在读取文件…" />
        ) : error ? (
          <div className="p-4">
            <Feedback title="读取文件失败">{error}</Feedback>
          </div>
        ) : file ? (
          hasPreview ? (
            /* Both panes stay mounted so each keeps its own scroll position;
             * the inactive pane is inert and invisible. */
            <>
              <div
                aria-hidden={viewMode !== 'preview'}
                inert={viewMode !== 'preview'}
                className={cn(
                  'h-full overflow-auto',
                  viewMode === 'preview' ? '' : 'pointer-events-none invisible absolute inset-0',
                )}
              >
                {ext === 'html' || ext === 'htm' ? (
                  <HtmlFilePreview content={text} name={file.name} />
                ) : ext === 'csv' ? (
                  <CsvPreview content={text} />
                ) : (
                  <div className="p-4">
                    <Markdown text={text} />
                  </div>
                )}
              </div>
              <div
                ref={scrollRef}
                aria-hidden={viewMode !== 'source'}
                inert={viewMode !== 'source'}
                className={cn(
                  'h-full overflow-auto',
                  viewMode === 'source' ? '' : 'pointer-events-none invisible absolute inset-0',
                )}
              >
                <SourceCodeBlock text={text} ext={ext} lineCount={lineCount} wrap={wrap} />
              </div>
            </>
          ) : imageMime ? (
            <div className="flex h-full justify-center overflow-auto p-4">
              <img src={dataUrl} alt={file.name} className="max-w-full rounded-md object-contain" />
            </div>
          ) : videoMime ? (
            <div ref={scrollRef} className="h-full overflow-auto">
              <VideoFilePreview src={dataUrl} name={file.name} t={agentT} />
            </div>
          ) : isPdf || audioMime ? (
            <div ref={scrollRef} className="h-full overflow-auto">
              <DocumentFilePreview
                src={dataUrl}
                mime={isPdf ? 'application/pdf' : audioMime!}
                name={file.name}
                t={agentT}
              />
            </div>
          ) : file.isText && (ext === 'diff' || ext === 'patch') ? (
            <div ref={scrollRef} className="h-full overflow-auto p-2">
              <PierreFileDiff patch={text} view="unified" overflow="wrap" />
            </div>
          ) : file.isText ? (
            <div ref={scrollRef} className="h-full overflow-auto">
              <SourceCodeBlock text={text} ext={ext} lineCount={lineCount} wrap={wrap} />
            </div>
          ) : (
            <div className="p-4 text-xs text-muted-foreground">二进制文件，暂不支持预览。</div>
          )
        ) : null}
      </div>
      {file?.isText && text && (
        <FileSelectionMenu
          panelRef={bodyRef}
          content={text}
          mode={hasPreview ? viewMode : ext}
          onAddToChat={onAddToChat ?? (() => {})}
          t={agentT}
        />
      )}
    </div>
  );
}
