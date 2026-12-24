/* Floating selection actions for the file preview: "add to chat" and copy.
 * Adapted from rdev's file-selection-menu.tsx; uses a fixed-position portal
 * anchored to the live selection rect and keeps the selection while clicking. */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../../../components/ui';
import { copyText } from './compat';
import { readPanelSelection, type PanelSelection } from './panel-selection';
import type { Translator } from './types';

export function FileSelectionMenu({
  panelRef,
  content,
  mode,
  onAddToChat,
  t,
}: {
  panelRef: RefObject<HTMLDivElement | null>;
  content: string;
  mode: string;
  onAddToChat: (text: string) => void;
  t: Translator;
}) {
  const [selection, setSelection] = useState<PanelSelection | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSelection(null);
    const panel = panelRef.current;
    if (!panel) return;
    const doc = panel.ownerDocument;
    const view = doc.defaultView;
    if (!view) return;
    let frame: number | null = null;
    let pointerDown = false;
    let startedHere = false;
    const inMenu = (event: Event) =>
      event.composedPath().some(
        (target) => target instanceof HTMLElement && target.hasAttribute('data-file-selection-menu'),
      );
    const cancelFrame = () => {
      if (frame !== null) view.cancelAnimationFrame(frame);
      frame = null;
    };
    const dismiss = () => {
      cancelFrame();
      setSelection(null);
    };
    const report = () => {
      cancelFrame();
      frame = view.requestAnimationFrame(() => {
        frame = null;
        setSelection(panel.isConnected ? readPanelSelection(panel) : null);
      });
    };
    const down = (event: PointerEvent) => {
      if (inMenu(event)) return;
      pointerDown = true;
      startedHere = Boolean(
        event.composedPath().some((target) => target instanceof Node && panel.contains(target)),
      );
      dismiss();
    };
    const release = (event: Event) => {
      if (inMenu(event)) return;
      pointerDown = false;
      if (startedHere) report();
      startedHere = false;
    };
    const changed = () => {
      if (!pointerDown) report();
    };
    const keyup = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss();
      else changed();
    };
    doc.addEventListener('pointerdown', down);
    doc.addEventListener('pointerup', release);
    doc.addEventListener('pointercancel', release);
    doc.addEventListener('selectionchange', changed);
    doc.addEventListener('keyup', keyup);
    panel.addEventListener('scroll', dismiss, true);
    view.addEventListener('resize', dismiss);
    return () => {
      cancelFrame();
      doc.removeEventListener('pointerdown', down);
      doc.removeEventListener('pointerup', release);
      doc.removeEventListener('pointercancel', release);
      doc.removeEventListener('selectionchange', changed);
      doc.removeEventListener('keyup', keyup);
      panel.removeEventListener('scroll', dismiss, true);
      view.removeEventListener('resize', dismiss);
    };
  }, [panelRef, content, mode]);

  if (!selection) return null;
  const rect = selection.rect;
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - 220));
  const top = Math.max(8, rect.top - 36);

  return createPortal(
    <div
      ref={menuRef}
      data-file-selection-menu=""
      role="toolbar"
      aria-label={t('agent.messageActions')}
      onMouseDown={(event) => event.preventDefault()}
      className="fixed z-50 flex items-center gap-0.5 rounded-md border border-border bg-popover p-0.5 text-xs text-popover-foreground shadow-md"
      style={{ left, top }}
    >
      <button
        type="button"
        className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-xs text-foreground transition-colors hover:bg-surface-recessed focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          const live = panelRef.current ? readPanelSelection(panelRef.current) : null;
          if (live && live.text === selection.text) {
            onAddToChat(live.text);
            panelRef.current?.ownerDocument.getSelection()?.removeAllRanges();
          }
          setSelection(null);
        }}
      >
        <Icon name="messagePlus" className="size-3" />
        {t('agent.addToChat')}
      </button>
      <button
        type="button"
        aria-label={t('common.copy')}
        title={t('common.copy')}
        className="inline-flex cursor-pointer items-center justify-center rounded px-1.5 py-1 text-foreground transition-colors hover:bg-surface-recessed focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          void copyText(selection.text).finally(() => setSelection(null));
        }}
      >
        <Icon name="copy" className="size-3" />
      </button>
    </div>,
    document.body,
  );
}
