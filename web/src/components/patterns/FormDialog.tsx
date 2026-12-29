import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Icon } from '../ui';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../bb/dialog';

const CloseContext = createContext<(() => void) | null>(null);

export interface FormDialogProps {
  title: string;
  caption?: string;
  children: ReactNode;
  onClose(): void;
  pending?: boolean;
  dirty?: boolean;
  wide?: boolean;
}

export function FormDialog({
  title,
  caption,
  children,
  onClose,
  pending = false,
  dirty = false,
  wide = false,
}: FormDialogProps) {
  const [open, setOpen] = useState(true);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const discard = useRef<HTMLButtonElement>(null);
  const returnTarget = useRef<HTMLElement | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const closing = useRef(false);

  useEffect(() => {
    if (!dirty) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [dirty]);

  useEffect(() => {
    if (confirmDiscard) discard.current?.focus();
  }, [confirmDiscard]);

  function finish() {
    closing.current = true;
    setOpen(false);
  }
  function close() {
    if (pending || closing.current) return;
    if (dirty) {
      if (!confirmDiscard) {
        previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setConfirmDiscard(true);
      }
    } else finish();
  }
  function keepEditing() {
    setConfirmDiscard(false);
    requestAnimationFrame(() => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
      else content.current?.querySelector<HTMLElement>('[data-dialog-title]')?.focus({ preventScroll: true });
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        ref={content}
        className="ao-bb-admin-dialog"
        wide={wide}
        hideCloseButton
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (
            !returnTarget.current &&
            document.activeElement instanceof HTMLElement &&
            document.activeElement !== document.body
          ) {
            returnTarget.current = document.activeElement;
          }
          const target =
            content.current?.querySelector<HTMLElement>('[data-dialog-focus]:not([disabled])') ??
            content.current?.querySelector<HTMLElement>(
              'input:not([type="hidden"]):not([disabled]):not([readonly]),select:not([disabled]):not([aria-hidden="true"]),[role="combobox"]:not([disabled]),textarea:not([disabled])',
            ) ??
            content.current?.querySelector<HTMLElement>('[data-dialog-title]');
          target?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (content.current?.isConnected && !closing.current) return;
          const trigger = returnTarget.current;
          if (trigger?.isConnected && !trigger.hasAttribute('disabled')) trigger.focus({ preventScroll: true });
          else if (!document.querySelector('[role="dialog"][data-state="open"]')) {
            document.getElementById('workspace-main')?.focus({ preventScroll: true });
          }
        }}
        onAfterCloseAutoFocus={() => {
          if (closing.current) onClose();
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          if (event.isComposing || event.keyCode === 229) return;
          if (confirmDiscard) keepEditing();
          else close();
        }}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader className="ao-bb-admin-header">
          <div className="ao-bb-admin-header-copy">
            <DialogTitle data-dialog-title tabIndex={-1}>
              {title}
            </DialogTitle>
            <DialogDescription className={caption ? undefined : 'sr-only'}>
              {caption || '管理操作'}
            </DialogDescription>
          </div>
          <Button
            kind="quiet"
            size="icon"
            className="ao-bb-admin-close"
            aria-label="关闭窗口"
            onClick={close}
            disabled={pending}
          >
            <Icon name="close" />
          </Button>
        </DialogHeader>
        {confirmDiscard && (
          <div className="ao-dialog-discard" role="alert">
            <span className="ao-dialog-discard-copy">
              <Icon name="alert" size={14} className="shrink-0" />
              <p>当前表单有未保存的更改，关闭后将不会保留。</p>
            </span>
            <div className="ao-dialog-discard-actions">
              <Button ref={discard} onClick={keepEditing}>
                继续编辑
              </Button>
              <Button kind="destructive" onClick={finish}>
                放弃改动
              </Button>
            </div>
          </div>
        )}
        <div className="ao-bb-admin-body" inert={confirmDiscard || undefined}>
          <CloseContext.Provider value={close}>{children}</CloseContext.Provider>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Backwards-compatible alias while feature callers migrate to FormDialog. */
export const AdminDialog = FormDialog;

export interface FormActionsProps {
  cancel(): void;
  saving: boolean;
  text: string;
  disabled?: boolean;
  savingText?: string;
  cancelText?: string;
}

export function FormActions({
  cancel,
  saving,
  text,
  disabled,
  savingText = '正在保存…',
  cancelText = '取消',
}: FormActionsProps) {
  const close = useContext(CloseContext) ?? cancel;
  return (
    <DialogFooter className="admin-actions ao-dialog-footer">
      <Button onClick={close} disabled={saving}>
        {cancelText}
      </Button>
      <Button kind="primary" type="submit" disabled={saving || disabled}>
        {saving ? savingText : text}
      </Button>
    </DialogFooter>
  );
}

export function areDraftsDifferent(before: object, draft: object) {
  return JSON.stringify(before) !== JSON.stringify(draft);
}
