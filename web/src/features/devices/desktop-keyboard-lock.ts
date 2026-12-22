/* Ported from RDev `web/ui/lib/desktop-keyboard-lock.ts`:
 * Optional Fullscreen Keyboard Lock API lease so browser-reserved shortcuts
 * (e.g. Ctrl+W, Ctrl+T, Alt+Left) reach the remote desktop while Escape remains
 * browser-owned to exit capture safely.
 */

type KeyboardLock = {
  lock(keys?: string[]): Promise<void>;
  unlock(): void;
};

const REMOTE_KEYS = [
  'AltLeft',
  'AltRight',
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'MetaLeft',
  'MetaRight',
  'Tab',
  'ContextMenu',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((key) => `Key${key}`),
  ...'0123456789'.split('').map((key) => `Digit${key}`),
];

const owners = new WeakMap<Document, object>();

export function attachDesktopKeyboardLock(
  target: HTMLElement,
  allowed: () => boolean,
): () => void {
  const doc = target.ownerDocument;
  const win = doc.defaultView;
  const keyboard = (win?.navigator as (Navigator & { keyboard?: KeyboardLock }) | undefined)
    ?.keyboard;
  if (!keyboard?.lock || !keyboard.unlock) return () => {};

  const owner = {};
  let generation = 0;
  let requested = false;
  let disposed = false;

  const eligible = () =>
    !disposed &&
    target.isConnected &&
    !doc.hidden &&
    doc.hasFocus() &&
    doc.activeElement === target &&
    allowed() &&
    Boolean(doc.fullscreenElement?.contains(target));

  const release = () => {
    generation++;
    requested = false;
    if (owners.get(doc) !== owner) return;
    owners.delete(doc);
    keyboard.unlock();
  };

  const sync = () => {
    if (!eligible()) {
      release();
      return;
    }
    if (requested && owners.get(doc) === owner) return;
    requested = true;
    owners.set(doc, owner);
    const token = ++generation;
    try {
      Promise.resolve(keyboard.lock([...REMOTE_KEYS])).then(
        () => {
          if (owners.get(doc) !== owner || token !== generation) return;
          if (!eligible()) release();
        },
        () => {
          if (token === generation) release();
        },
      );
    } catch {
      release();
    }
  };

  const events = ['fullscreenchange', 'visibilitychange', 'focusin', 'focusout'] as const;
  for (const ev of events) doc.addEventListener(ev, sync);
  win?.addEventListener('blur', release);
  win?.addEventListener('focus', sync);
  target.addEventListener('pointerdown', sync);
  sync();

  return () => {
    disposed = true;
    for (const ev of events) doc.removeEventListener(ev, sync);
    win?.removeEventListener('blur', release);
    win?.removeEventListener('focus', sync);
    target.removeEventListener('pointerdown', sync);
    release();
  };
}
