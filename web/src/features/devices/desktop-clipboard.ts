/* Ported from RDev `web/ui/lib/desktop-clipboard.ts`:
 * 4-mode clipboard synchronization state machine (off / remote-to-local /
 * local-to-remote / bidirectional) supporting rich MIME items + echo suppression.
 */
import { useRef } from 'react';
import {
  base64ToBytes,
  bytesToBase64,
  clipboardFingerprint,
  normalizeClipboardItems,
  type ClipCaps,
  type ClipItem,
  type WeylusClipboardEvent,
} from './desktop-weylus';

export type ClipboardSyncMode = 'off' | 'remote-to-local' | 'local-to-remote' | 'bidirectional';

export interface DesktopClipboardDeps {
  active: () => boolean;
  mode: () => ClipboardSyncMode;
  isWeylus: () => boolean;
  isOpen: () => boolean;
  sendWeylus: (message: unknown) => void;
  sendMjpeg: (message: unknown) => void;
  setClipStatus: (status: string) => void;
  setCaps?: (capabilities: ClipCaps | null) => void;
}

export interface DesktopClipboard {
  setCapabilities: (capabilities: ClipCaps | null) => void;
  start: () => void;
  stop: () => void;
  poll: () => void;
  handleRemote: (event: WeylusClipboardEvent) => void;
  failRemote: (message: string) => void;
}

const POLL_MS = 1000;
const READ_PENDING_TIMEOUT_MS = 10_000;
const PENDING_ECHO_TIMEOUT_MS = 5_000;

async function writeOwnedClipboard(
  current: () => boolean,
  write: () => Promise<void>,
  commit: () => void,
  failed: (error: unknown) => void,
): Promise<void> {
  if (!current()) return;
  try {
    await write();
    if (current()) commit();
  } catch (error) {
    if (current()) failed(error);
  }
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message || String(err) : String(err);
}

export function createDesktopClipboard(deps: DesktopClipboardDeps): DesktopClipboard {
  let caps: ClipCaps | null = null;
  let generation = 0;
  let pollTimer: number | undefined;
  let readPending = false;
  let readPendingSince = 0;
  let localReadPending = false;
  let remoteWritePending = false;
  let lastLocalFp: string | null = null;
  let lastRemoteFp: string | null = null;
  let pendingRemoteFp: string | null = null;
  let pendingRemoteUntil = 0;

  const syncsRemoteToLocal = () =>
    (deps.mode() === 'remote-to-local' || deps.mode() === 'bidirectional') &&
    caps?.read !== false;

  const syncsLocalToRemote = () =>
    (deps.mode() === 'local-to-remote' || deps.mode() === 'bidirectional') &&
    caps?.write !== false;

  const stop = () => {
    generation++;
    remoteWritePending = false;
    window.clearInterval(pollTimer);
    pollTimer = undefined;
    readPending = false;
    readPendingSince = 0;
    localReadPending = false;
  };

  const requestRemoteClipboard = () => {
    if (!caps || !syncsRemoteToLocal() || !deps.isOpen()) return;
    if (readPending && Date.now() - readPendingSince < READ_PENDING_TIMEOUT_MS) return;
    readPending = true;
    readPendingSince = Date.now();
    if (deps.isWeylus()) {
      deps.sendWeylus('GetClipboard');
    } else {
      deps.sendMjpeg({ type: 'clipboard', action: 'read' });
    }
  };

  const readBrowserClipboardItems = async (): Promise<ClipItem[]> => {
    const allowed: Record<string, boolean> = Object.fromEntries(
      (caps?.formats || ['text/plain']).map((format) => [format, true]),
    );
    const maxBytes = caps?.maxBytes && caps.maxBytes > 0 ? caps.maxBytes : 16 * 1024 * 1024;
    let totalBytes = 0;
    const result: ClipItem[] = [];
    if (navigator.clipboard?.read) {
      for (const clipboardItem of await navigator.clipboard.read()) {
        for (const type of clipboardItem.types) {
          const mime = type.split(';', 1)[0].toLowerCase();
          if (!allowed[mime]) continue;
          const blob = await clipboardItem.getType(type);
          if (blob.size > maxBytes || totalBytes + blob.size > maxBytes) continue;
          const bytes = new Uint8Array(await blob.arrayBuffer());
          if (totalBytes + bytes.byteLength > maxBytes) continue;
          totalBytes += bytes.byteLength;
          result.push({ mime, data: bytesToBase64(bytes) });
        }
      }
    }
    if (!result.length && navigator.clipboard?.readText && allowed['text/plain']) {
      const text = await navigator.clipboard.readText();
      if (text) {
        const bytes = new TextEncoder().encode(text);
        if (bytes.byteLength <= maxBytes) {
          result.push({ mime: 'text/plain', data: bytesToBase64(bytes) });
        }
      }
    }
    return result;
  };

  const writeBrowserClipboardItems = async (event: WeylusClipboardEvent) => {
    const items = normalizeClipboardItems(event);
    if (!items.length) throw new Error('远程剪贴板为空');
    if (navigator.clipboard?.write && typeof ClipboardItem === 'function') {
      const data: Record<string, Blob> = {};
      for (const item of items) {
        if (typeof ClipboardItem.supports !== 'function' || ClipboardItem.supports(item.mime)) {
          data[item.mime] = new Blob([base64ToBytes(item.data) as BlobPart], { type: item.mime });
        }
      }
      if (Object.keys(data).length) {
        await navigator.clipboard.write([new ClipboardItem(data)]);
        return;
      }
    }
    const text = items.find((item) => item.mime === 'text/plain');
    if (!text || !navigator.clipboard?.writeText) {
      throw new Error('浏览器不支持写入该剪贴板格式');
    }
    await navigator.clipboard.writeText(new TextDecoder().decode(base64ToBytes(text.data)));
  };

  const syncLocalClipboard = async () => {
    if (!caps || !syncsLocalToRemote() || localReadPending || remoteWritePending || !deps.isOpen()) {
      return;
    }
    const startGen = generation;
    localReadPending = true;
    try {
      const items = await readBrowserClipboardItems();
      if (
        startGen !== generation ||
        !deps.active() ||
        !syncsLocalToRemote() ||
        remoteWritePending ||
        !items.length
      ) {
        return;
      }
      const fingerprint = clipboardFingerprint(items);
      if (lastLocalFp === null) {
        lastLocalFp = fingerprint;
        if (deps.mode() === 'bidirectional') return;
      } else if (fingerprint === lastLocalFp) {
        return;
      } else {
        lastLocalFp = fingerprint;
      }
      pendingRemoteFp = fingerprint;
      pendingRemoteUntil = Date.now() + PENDING_ECHO_TIMEOUT_MS;
      if (deps.isWeylus()) {
        deps.sendWeylus({ SetClipboard: { items } });
      } else {
        const plain = items.find((i) => i.mime === 'text/plain');
        if (plain) {
          const text = new TextDecoder().decode(base64ToBytes(plain.data));
          deps.sendMjpeg({ type: 'clipboard', action: 'write', text });
        }
      }
      deps.setClipStatus(`已同步本地 → 远程（${items.map((item) => item.mime).join(', ')}）`);
    } catch (err) {
      if (startGen === generation) {
        deps.setClipStatus(`读取本地剪贴板失败：${errMsg(err)}`);
      }
    } finally {
      if (startGen === generation) localReadPending = false;
    }
  };

  const poll = () => {
    if (!deps.active()) return;
    requestRemoteClipboard();
    void syncLocalClipboard();
  };

  const start = () => {
    stop();
    lastLocalFp = null;
    lastRemoteFp = null;
    pendingRemoteFp = null;
    if (!caps || deps.mode() === 'off') return;
    poll();
    pollTimer = window.setInterval(poll, POLL_MS);
  };

  const setCapabilities = (capabilities: ClipCaps | null) => {
    caps = capabilities && capabilities.supported ? capabilities : null;
    deps.setCaps?.(caps);
    if (!caps) {
      stop();
      deps.setClipStatus('');
      return;
    }
    const formats = caps.formats || ['text/plain'];
    deps.setClipStatus(`剪贴板可用：${formats.join(', ')}`);
    start();
  };

  const handleRemote = (event: WeylusClipboardEvent) => {
    readPending = false;
    readPendingSince = 0;
    const items = normalizeClipboardItems(event);
    if (!deps.active() || !syncsRemoteToLocal() || !items.length) return;
    const fingerprint = clipboardFingerprint(items);
    if (pendingRemoteFp !== null) {
      if (fingerprint === pendingRemoteFp) {
        lastRemoteFp = fingerprint;
        pendingRemoteFp = null;
        pendingRemoteUntil = 0;
        return;
      }
      if (Date.now() < pendingRemoteUntil) return;
      pendingRemoteFp = null;
      pendingRemoteUntil = 0;
    }
    if (lastRemoteFp === null && deps.mode() === 'bidirectional') {
      lastRemoteFp = fingerprint;
      return;
    }
    if (fingerprint === lastRemoteFp || remoteWritePending) return;
    const startGen = generation;
    const current = () =>
      startGen === generation && deps.isOpen() && deps.active() && syncsRemoteToLocal();
    remoteWritePending = true;
    void writeOwnedClipboard(
      current,
      () => writeBrowserClipboardItems({ items }),
      () => {
        lastRemoteFp = fingerprint;
        lastLocalFp = fingerprint;
        deps.setClipStatus(`已同步远程 → 本地（${items.map((item) => item.mime).join(', ')}）`);
      },
      (err) => {
        deps.setClipStatus(`写入本地剪贴板失败：${errMsg(err)}`);
      },
    ).finally(() => {
      if (startGen === generation) remoteWritePending = false;
    });
  };

  const failRemote = (message: string) => {
    readPending = false;
    readPendingSince = 0;
    pendingRemoteFp = null;
    pendingRemoteUntil = 0;
    deps.setClipStatus(message);
  };

  return { setCapabilities, start, stop, poll, handleRemote, failRemote };
}

export function useDesktopClipboard(deps: DesktopClipboardDeps): DesktopClipboard {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const ref = useRef<DesktopClipboard | null>(null);
  ref.current ??= createDesktopClipboard({
    active: () => depsRef.current.active(),
    mode: () => depsRef.current.mode(),
    isWeylus: () => depsRef.current.isWeylus(),
    isOpen: () => depsRef.current.isOpen(),
    sendWeylus: (m) => depsRef.current.sendWeylus(m),
    sendMjpeg: (m) => depsRef.current.sendMjpeg(m),
    setClipStatus: (s) => depsRef.current.setClipStatus(s),
    setCaps: (c) => depsRef.current.setCaps?.(c),
  });
  return ref.current;
}
