import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Icon, cn } from '../../components/ui';

const CloseContext = createContext<(() => void) | null>(null);

export function AdminDialog({ title, caption, children, onClose, pending = false, dirty = false, wide = false }: {
  title: string; caption?: string; children: ReactNode; onClose(): void; pending?: boolean; dirty?: boolean; wide?: boolean;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const discard = useRef<HTMLButtonElement>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const trigger = document.activeElement;
    if (!element.open) element.showModal();
    const target = element.querySelector<HTMLElement>('[data-dialog-focus]') ??
      element.querySelector<HTMLElement>('input:not([type="hidden"]):not([disabled]),select:not([disabled]),textarea:not([disabled])') ??
      element.querySelector<HTMLElement>('[data-dialog-title]');
    target?.focus();
    return () => {
      if (element.open) element.close();
      requestAnimationFrame(() => {
        if (trigger instanceof HTMLElement && trigger.isConnected && trigger !== document.body && !trigger.hasAttribute('disabled')) {
          trigger.focus({ preventScroll: true });
        } else if (!document.querySelector('dialog[open]')) {
          document.getElementById('workspace-main')?.focus({ preventScroll: true });
        }
      });
    };
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [dirty]);

  useEffect(() => { if (confirmDiscard) discard.current?.focus(); }, [confirmDiscard]);

  function close() {
    if (pending) return;
    if (dirty) setConfirmDiscard(true); else onClose();
  }
  function keepEditing() {
    setConfirmDiscard(false);
    dialog.current?.querySelector<HTMLElement>('[data-dialog-title]')?.focus();
  }

  return <dialog ref={dialog} className={cn('ao-admin-dialog', wide && 'ao-admin-dialog-wide')}
    aria-labelledby={id} aria-describedby={caption ? id + '-caption' : undefined}
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <div className="ao-dialog-layout">
      <header className="ao-dialog-header">
        <div><h2 id={id} data-dialog-title tabIndex={-1}>{title}</h2>{caption && <p id={id + '-caption'}>{caption}</p>}</div>
        <Button kind="quiet" size="icon" aria-label="关闭窗口" onClick={close} disabled={pending}><Icon name="close" /></Button>
      </header>
      {confirmDiscard && <div className="ao-dialog-discard" role="alert">
        <p>有未保存的改动，要放弃吗？</p>
        <Button ref={discard} onClick={keepEditing}>继续编辑</Button>
        <Button onClick={onClose}>放弃改动</Button>
      </div>}
      <div className="ao-dialog-body" inert={confirmDiscard || undefined}><CloseContext.Provider value={close}>{children}</CloseContext.Provider></div>
    </div>
  </dialog>;
}

export function FormActions({ cancel, saving, text, disabled }: {
  cancel(): void; saving: boolean; text: string; disabled?: boolean;
}) {
  const close = useContext(CloseContext) ?? cancel;
  return <div className="admin-actions ao-dialog-footer">
    <Button onClick={close} disabled={saving}>取消</Button>
    <Button kind="primary" type="submit" disabled={saving || disabled}>{saving ? '正在保存…' : text}</Button>
  </div>;
}

export function areDraftsDifferent(before: object, draft: object) {
  return JSON.stringify(before) !== JSON.stringify(draft);
}
