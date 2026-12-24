/* Image preview shared by composer attachments, sent messages and remote
 * read_file results. Adapted from rdev/web/ui/components/agent/image-preview.tsx;
 * the lightbox is a compact in-repo overlay (no pan-zoom dependency). */
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../../../components/ui';
import { agentT } from './compat';
import { cn } from './compat';

type PreviewImage = { src: string; name: string };

const isPreviewSource = (src: string) =>
  /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|bmp);base64,/.test(src) || /^blob:/.test(src);

const CHECKER_STYLE: React.CSSProperties = {
  backgroundColor: 'color-mix(in oklch, var(--foreground) 5%, var(--background))',
  backgroundImage:
    'conic-gradient(color-mix(in oklch, var(--foreground) 14%, var(--background)) 25%, transparent 0 50%, color-mix(in oklch, var(--foreground) 14%, var(--background)) 0 75%, transparent 0)',
  backgroundSize: '16px 16px',
};

function Lightbox({
  images,
  index,
  onIndexChange,
  onClose,
}: {
  images: PreviewImage[];
  index: number;
  onIndexChange: (next: number) => void;
  onClose: () => void;
}) {
  const [zoom, setZoom] = useState(1);
  const current = images[index];
  const hasNavigation = images.length > 1;
  const move = useCallback(
    (direction: 1 | -1) => {
      if (!hasNavigation) return;
      onIndexChange((index + direction + images.length) % images.length);
    },
    [hasNavigation, index, images.length, onIndexChange],
  );

  useEffect(() => {
    setZoom(1);
  }, [index]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowRight') {
        move(1);
      } else if (event.key === 'ArrowLeft') {
        move(-1);
      } else if (event.key === '+' || event.key === '=') {
        setZoom((z) => Math.min(4, z * 1.25));
      } else if (event.key === '-') {
        setZoom((z) => Math.max(0.25, z / 1.25));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [move, onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={current.name}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 bg-gradient-to-b from-black/60 to-transparent px-4 py-3 text-xs text-white">
        <span className="min-w-0 truncate">{current.name}</span>
        <div className="flex shrink-0 items-center gap-1">
          {hasNavigation && (
            <span className="mr-2 tabular-nums text-white/70">
              {index + 1} / {images.length}
            </span>
          )}
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))}
            aria-label="缩小"
            className="flex size-8 items-center justify-center rounded-md hover:bg-white/15"
          >
            −
          </button>
          <span className="w-10 text-center tabular-nums text-white/80">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(4, z * 1.25))}
            aria-label="放大"
            className="flex size-8 items-center justify-center rounded-md hover:bg-white/15"
          >
            +
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={agentT('agent.imageClose')}
            className="flex size-8 items-center justify-center rounded-md hover:bg-white/15"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      </div>

      {hasNavigation && (
        <button
          type="button"
          onClick={() => move(-1)}
          aria-label={agentT('agent.imagePrevious')}
          className="absolute left-3 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60"
        >
          <Icon name="left" size={18} />
        </button>
      )}
      <img
        src={current.src}
        alt={current.name}
        draggable={false}
        style={{ transform: `scale(${zoom})` }}
        className="max-h-[82vh] max-w-[86vw] object-contain transition-transform duration-100 select-none"
      />
      {hasNavigation && (
        <button
          type="button"
          onClick={() => move(1)}
          aria-label={agentT('agent.imageNext')}
          className="absolute right-3 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60"
        >
          <Icon name="right" size={18} />
        </button>
      )}
    </div>
  );
}

export function ImagePreview({
  src,
  name,
  className,
  gallery,
  sent = false,
}: PreviewImage & {
  className?: string;
  gallery?: PreviewImage[];
  sent?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  useEffect(() => {
    setOpen(false);
    setIndex(0);
    setFailed(false);
    setAttempt(0);
  }, [src, name]);
  if (!isPreviewSource(src)) return null;

  const images = (open ? gallery?.filter((image) => isPreviewSource(image.src)) : undefined) ?? [];
  let triggerIndex = images.findIndex((image) => image.src === src && image.name === name);
  if (triggerIndex < 0) {
    triggerIndex = images.length;
    images.push({ src, name });
  }

  return (
    <>
      <button
        type="button"
        aria-label={failed ? `${agentT('agent.imageRetry')}: ${name}` : name}
        title={failed ? agentT('agent.imageLoadFailed') : name}
        onClick={() => {
          if (failed) {
            setFailed(false);
            setAttempt((value) => value + 1);
            return;
          }
          setIndex(triggerIndex);
          setOpen(true);
        }}
        className={cn(
          'block max-w-full overflow-hidden rounded-md border focus-visible:ring-2 focus-visible:ring-ring',
          sent ? 'border-surface-selected bg-surface-raised' : 'border-border bg-surface-recessed',
          failed ? 'cursor-pointer' : 'cursor-zoom-in',
        )}
      >
        {failed ? (
          <span
            role="status"
            className={cn(
              'flex min-h-16 flex-col items-center justify-center gap-1 p-2 text-xs text-muted-foreground',
              className,
            )}
          >
            <Icon name="alert" size={16} />
            <span className="sr-only">{agentT('agent.imageLoadFailed')}</span>
            <span>{agentT('agent.imageRetry')}</span>
          </span>
        ) : (
          <img
            key={attempt}
            onError={() => setFailed(true)}
            src={src}
            alt={name}
            loading="lazy"
            decoding="async"
            style={CHECKER_STYLE}
            className={cn('max-h-64 max-w-full object-contain', className)}
          />
        )}
      </button>
      {open &&
        createPortal(
          <Lightbox
            images={images}
            index={index}
            onIndexChange={setIndex}
            onClose={() => setOpen(false)}
          />,
          document.body,
        )}
    </>
  );
}
