/* RDev-aligned multi-tab, split-pane, theme-aware xterm.js remote terminal workspace. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import type { Device } from '../../api/contracts';
import { createApiClient } from '../../api/client';
import { buildAdminWSUrl } from '../../api/telemetry';
import { Card, Icon, Tooltip, cn } from '../../components/ui';
import { useSession } from '../../state/session';
import { DEVICE_DRAG_MIME } from './DeviceRail';
import { readTerminalFontFamily, readXtermTheme } from './xterm-theme';
import {
  MAX_TERMINAL_PANES,
  SplitContainer,
  clampSplitPairFraction,
  countPanes,
  listPanes,
  removePane,
  resizeSplit,
  setFocus,
  singlePaneLayout,
  splitPane,
  type PaneNode,
  type SplitLayout,
} from './split-layout';

const request = () => createApiClient(window.location.href);
const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

type TabStatus = 'connecting' | 'connected' | 'closed' | 'error';

interface TermTab {
  id: number;
  deviceId: number;
  label: string;
  term: XTerm;
  fit: FitAddon;
  ws: WebSocket | null;
  status: TabStatus;
  error: string;
  paneEl: HTMLDivElement;
  opened: boolean;
  connectPending: boolean;
  disposed: boolean;
}

interface TabMeta {
  id: number;
  deviceId: number;
  label: string;
  status: TabStatus;
  error: string;
  cols: number;
  rows: number;
}

interface PaneTabs {
  tabs: number[];
  active: number | null;
}

const MOBILE_KEYS: { label: string; key: string }[] = [
  { label: 'Esc', key: '\u001b' },
  { label: 'Tab', key: '\t' },
  { label: 'Ctrl+C', key: '\u0003' },
  { label: 'Ctrl+D', key: '\u0004' },
  { label: '↑', key: '\u001b[A' },
  { label: '↓', key: '\u001b[B' },
  { label: '←', key: '\u001b[D' },
  { label: '→', key: '\u001b[C' },
  { label: 'Enter', key: '\r' },
];

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function decodeBase64Bytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function LeafHost({
  leafId,
  hostsRef,
  onResize,
}: {
  leafId: string;
  hostsRef: { current: Map<string, HTMLDivElement> };
  onResize: (leafId: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    hostsRef.current.set(leafId, el);
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => onResize(leafId)) : null;
    observer?.observe(el);
    onResize(leafId);
    return () => {
      observer?.disconnect();
      hostsRef.current.delete(leafId);
    };
  }, [leafId, hostsRef, onResize]);
  return <div ref={ref} className="absolute inset-0 p-2" />;
}

export function TerminalWorkspace({
  device,
  online,
  devices,
  embedded = false,
}: {
  device: Device;
  online: boolean;
  devices?: Device[];
  /** Render edge-to-edge without outer Card chrome when embedded inside a secondary side panel. */
  embedded?: boolean;
}) {
  const { session } = useSession();
  const token = session?.token ?? '';

  const [metas, setMetas] = useState<TabMeta[]>([]);
  const [splitLayout, setSplitLayout] = useState<SplitLayout>(() => singlePaneLayout());
  const [paneTabs, setPaneTabs] = useState<Map<string, PaneTabs>>(() => new Map());
  const [fontSize, setFontSize] = useState(13);
  const [dragPaneId, setDragPaneId] = useState<string | null>(null);
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;

  const tabsRef = useRef<Map<number, TermTab>>(new Map());
  const counterRef = useRef(0);
  const leafHostsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const parkingRef = useRef<HTMLDivElement>(null);
  const paneTabsRef = useRef(paneTabs);
  paneTabsRef.current = paneTabs;
  const focusedPane = splitLayout.focusedPaneId;
  const focusedPaneRef = useRef(focusedPane);
  focusedPaneRef.current = focusedPane;

  const patchMeta = useCallback((id: number, patch: Partial<Omit<TabMeta, 'id'>>) => {
    setMetas((prev) => {
      const idx = prev.findIndex((m) => m.id === id);
      if (idx === -1) return prev;
      const next = prev.slice();
      next[idx] = { ...next[idx], ...patch };
      return next;
    });
  }, []);

  const fitTab = useCallback((tab: TermTab | undefined) => {
    if (!tab || !tab.opened || tab.disposed) return;
    if (tab.paneEl.clientWidth === 0 || tab.paneEl.clientHeight === 0) return;
    try {
      tab.fit.fit();
    } catch {
      /* ignore when detached */
    }
  }, []);

  const connectTab = useCallback(
    async (tab: TermTab) => {
      if (!token || tab.disposed) return;
      if (tab.ws) {
        try {
          tab.ws.close();
        } catch {
          /* ignore */
        }
        tab.ws = null;
      }

      tab.status = 'connecting';
      tab.error = '';
      patchMeta(tab.id, { status: 'connecting', error: '' });

      const cols = tab.term.cols || 80;
      const rows = tab.term.rows || 24;

      try {
        const created = await request()<{ sessionId: string; deviceId: number; wsPath: string }>(
          '/opsDevice/terminal/create',
          {
            token,
            method: 'POST',
            body: { deviceId: tab.deviceId, cols, rows },
          },
        );
        if (tab.disposed) return;

        const wsUrl = buildAdminWSUrl('/opsDevice/terminal/ws', {
          sessionId: created.sessionId,
          cols: String(cols),
          rows: String(rows),
        });

        const ws = new WebSocket(wsUrl);
        tab.ws = ws;

        ws.addEventListener('open', () => {
          if (tab.ws !== ws || tab.disposed) return;
          ws.send(JSON.stringify({ type: 'auth', token }));
          tab.status = 'connected';
          tab.error = '';
          patchMeta(tab.id, { status: 'connected', error: '' });
          fitTab(tab);
          tab.term.focus();
        });

        ws.addEventListener('message', (event) => {
          if (tab.ws !== ws || tab.disposed || typeof event.data !== 'string') return;
          try {
            const msg = JSON.parse(event.data) as {
              type?: string;
              data?: string;
              online?: boolean;
              error?: string;
            };
            if (msg.type === 'ready') {
              if (msg.online === false) {
                tab.status = 'error';
                tab.error = '目标设备当前未建立在线控制通道。';
                patchMeta(tab.id, { status: 'error', error: tab.error });
                tab.term.writeln('\r\n\x1b[33m[AuroraOps] 设备当前未在线，等待重连…\x1b[0m');
              }
            } else if (msg.type === 'output' && msg.data) {
              tab.term.write(decodeBase64Bytes(msg.data));
            } else if (msg.type === 'exit') {
              tab.status = 'closed';
              tab.error = msg.error || '';
              patchMeta(tab.id, { status: 'closed', error: tab.error });
              if (msg.error) {
                tab.term.writeln(`\r\n\x1b[31m[AuroraOps] 会话结束: ${msg.error}\x1b[0m`);
              } else {
                tab.term.writeln('\r\n\x1b[90m[AuroraOps] 远程终端会话已结束。\x1b[0m');
              }
            }
          } catch {
            /* ignore */
          }
        });

        ws.addEventListener('close', () => {
          if (tab.ws === ws && !tab.disposed) {
            tab.ws = null;
            if (tab.status !== 'error') {
              tab.status = 'closed';
              patchMeta(tab.id, { status: 'closed' });
            }
          }
        });

        ws.addEventListener('error', () => {
          if (tab.ws === ws && !tab.disposed) {
            tab.status = 'error';
            tab.error = '终端 WebSocket 连接异常中断。';
            patchMeta(tab.id, { status: 'error', error: tab.error });
          }
        });
      } catch (err) {
        if (tab.disposed) return;
        tab.status = 'error';
        tab.error = err instanceof Error ? err.message : '无法创建远程终端会话';
        patchMeta(tab.id, { status: 'error', error: tab.error });
      }
    },
    [token, patchMeta, fitTab],
  );

  const createTab = useCallback(
    (targetDevice: Device, paneId: string) => {
      const id = ++counterRef.current;
      const paneEl = document.createElement('div');
      paneEl.className = 'h-full w-full overflow-hidden';

      const term = new XTerm({
        cursorBlink: true,
        fontSize: fontSizeRef.current,
        lineHeight: 1.25,
        fontFamily: readTerminalFontFamily(),
        theme: readXtermTheme(),
        scrollback: 5000,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.loadAddon(new WebLinksAddon());

      const label = targetDevice.name || `设备 #${targetDevice.id}`;
      const tab: TermTab = {
        id,
        deviceId: targetDevice.id,
        label,
        term,
        fit,
        ws: null,
        status: 'connecting',
        error: '',
        paneEl,
        opened: false,
        connectPending: true,
        disposed: false,
      };

      term.onData((data) => {
        if (tab.ws && tab.ws.readyState === WebSocket.OPEN) {
          if (utf8Encoder) {
            tab.ws.send(utf8Encoder.encode(data));
          } else {
            tab.ws.send(JSON.stringify({ type: 'input', data: encodeBase64Utf8(data) }));
          }
        }
      });

      term.onResize(({ cols, rows }) => {
        patchMeta(id, { cols, rows });
        if (tab.ws && tab.ws.readyState === WebSocket.OPEN) {
          tab.ws.send(JSON.stringify({ type: 'resize', cols, rows }));
        }
      });

      tabsRef.current.set(id, tab);
      setMetas((prev) => [
        ...prev,
        { id, deviceId: targetDevice.id, label, status: 'connecting', error: '', cols: 80, rows: 24 },
      ]);
      setPaneTabs((prev) => {
        const next = new Map(prev);
        const cur = next.get(paneId) ?? { tabs: [], active: null };
        next.set(paneId, { tabs: [...cur.tabs, id], active: id });
        return next;
      });
      setSplitLayout((l) => setFocus(l, paneId));

      return id;
    },
    [patchMeta],
  );

  const disposeTab = useCallback((id: number) => {
    const tab = tabsRef.current.get(id);
    if (!tab) return;
    tab.disposed = true;
    try {
      tab.ws?.close();
    } catch {
      /* ignore */
    }
    tab.ws = null;
    try {
      tab.term.dispose();
    } catch {
      /* ignore */
    }
    tab.paneEl.remove();
    tabsRef.current.delete(id);
  }, []);

  const closeTab = useCallback(
    (id: number) => {
      disposeTab(id);
      setMetas((prev) => prev.filter((m) => m.id !== id));
      let emptyPaneToCollapse: string | null = null;
      setPaneTabs((prev) => {
        const next = new Map(prev);
        for (const [paneId, pt] of next.entries()) {
          if (!pt.tabs.includes(id)) continue;
          const remaining = pt.tabs.filter((t) => t !== id);
          if (remaining.length === 0 && next.size > 1) {
            next.delete(paneId);
            emptyPaneToCollapse = paneId;
          } else {
            const nextActive =
              pt.active === id ? (remaining[remaining.length - 1] ?? null) : pt.active;
            next.set(paneId, { tabs: remaining, active: nextActive });
          }
        }
        return next;
      });
      if (emptyPaneToCollapse) {
        const target = emptyPaneToCollapse;
        setSplitLayout((l) => (countPanes(l.root) > 1 ? removePane(l, target) : l));
      }
    },
    [disposeTab],
  );

  const activateTab = useCallback(
    (paneId: string, tabId: number) => {
      setPaneTabs((prev) => {
        const cur = prev.get(paneId);
        if (!cur || cur.active === tabId) return prev;
        const next = new Map(prev);
        next.set(paneId, { ...cur, active: tabId });
        return next;
      });
      setSplitLayout((l) => setFocus(l, paneId));
    },
    [],
  );

  const splitCurrentPane = useCallback(
    (paneId: string, side: 'right' | 'bottom') => {
      const res = splitPane(splitLayout, paneId, side);
      if (!res.newPaneId) return;
      setSplitLayout(res.layout);
      createTab(device, res.newPaneId);
    },
    [splitLayout, createTab, device],
  );

  const closePane = useCallback(
    (paneId: string) => {
      if (countPanes(splitLayout.root) <= 1) return;
      const pt = paneTabsRef.current.get(paneId);
      if (pt) {
        for (const tid of pt.tabs) {
          disposeTab(tid);
        }
        setMetas((prev) => prev.filter((m) => !pt.tabs.includes(m.id)));
      }
      setPaneTabs((prev) => {
        const next = new Map(prev);
        next.delete(paneId);
        return next;
      });
      setSplitLayout((l) => removePane(l, paneId));
    },
    [splitLayout.root, disposeTab],
  );

  /* Mount / park xterm DOM nodes whenever pane active tabs or layout change */
  useEffect(() => {
    const parking = parkingRef.current;
    const shownIds = new Set<number>();

    for (const pane of listPanes(splitLayout.root)) {
      const activeId = paneTabs.get(pane.paneId)?.active ?? null;
      const host = leafHostsRef.current.get(pane.paneId);
      if (activeId == null || !host) continue;
      const tab = tabsRef.current.get(activeId);
      if (!tab || tab.disposed) continue;
      shownIds.add(activeId);
      if (tab.paneEl.parentElement !== host) {
        host.innerHTML = '';
        host.appendChild(tab.paneEl);
      }
      if (!tab.opened) {
        tab.term.open(tab.paneEl);
        tab.opened = true;
      }
      requestAnimationFrame(() => {
        fitTab(tab);
        if (tab.connectPending && !tab.disposed) {
          tab.connectPending = false;
          void connectTab(tab);
        }
        if (pane.paneId === focusedPaneRef.current) {
          tab.term.focus();
        }
      });
    }

    if (parking) {
      for (const tab of tabsRef.current.values()) {
        if (!shownIds.has(tab.id) && tab.paneEl.parentElement !== parking) {
          parking.appendChild(tab.paneEl);
        }
      }
    }
  }, [paneTabs, splitLayout, fitTab, connectTab]);

  /* Open or focus a terminal tab for the selected device without destroying existing split sessions */
  useEffect(() => {
    if (!token || !device.id) return;
    // Check if a tab for this device is already open in any pane.
    for (const [paneId, pt] of paneTabsRef.current.entries()) {
      for (const tid of pt.tabs) {
        const tab = tabsRef.current.get(tid);
        if (tab && !tab.disposed && tab.deviceId === device.id) {
          activateTab(paneId, tid);
          return;
        }
      }
    }
    createTab(device, focusedPaneRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.id, token]);

  /* Dispose all terminal tabs only when unmounting the workspace */
  useEffect(() => {
    return () => {
      for (const id of Array.from(tabsRef.current.keys())) {
        disposeTab(id);
      }
    };
  }, [disposeTab]);

  const adjustFontSize = useCallback(
    (delta: number) => {
      setFontSize((prev) => {
        const next = Math.min(20, Math.max(11, prev + delta));
        for (const tab of tabsRef.current.values()) {
          if (tab.disposed) continue;
          tab.term.options.fontSize = next;
          fitTab(tab);
        }
        return next;
      });
    },
    [fitTab],
  );

  /* Sync xterm theme automatically whenever light/dark theme switches */
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      const theme = readXtermTheme();
      const fontFamily = readTerminalFontFamily();
      for (const tab of tabsRef.current.values()) {
        if (tab.disposed) continue;
        tab.term.options.theme = theme;
        tab.term.options.fontFamily = fontFamily;
        fitTab(tab);
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    });
    return () => observer.disconnect();
  }, [fitTab]);

  const handleLeafResize = useCallback(
    (leafId: string) => {
      const activeId = paneTabsRef.current.get(leafId)?.active;
      if (activeId == null) return;
      fitTab(tabsRef.current.get(activeId));
    },
    [fitTab],
  );

  const sendToFocusedTab = (data: string) => {
    const activeId = paneTabsRef.current.get(focusedPaneRef.current)?.active;
    if (activeId == null) return;
    const tab = tabsRef.current.get(activeId);
    if (!tab || !tab.ws || tab.ws.readyState !== WebSocket.OPEN) return;
    if (utf8Encoder) {
      tab.ws.send(utf8Encoder.encode(data));
    } else {
      tab.ws.send(JSON.stringify({ type: 'input', data: encodeBase64Utf8(data) }));
    }
    tab.term.focus();
  };

  const Shell = embedded ? 'div' : Card;

  return (
    <Shell
      className={
        embedded
          ? 'flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-sidebar'
          : 'flex h-[calc(100vh-14.5rem)] min-h-[480px] flex-col overflow-hidden bg-sidebar'
      }
    >
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <SplitContainer
          root={splitLayout.root}
          onResize={(path, childIndex, f) =>
            setSplitLayout((l) => resizeSplit(l, path, childIndex, clampSplitPairFraction(f)))
          }
          renderPane={(node: PaneNode) => {
            const paneId = node.paneId;
            const pt = paneTabs.get(paneId);
            const paneMetas = (pt?.tabs ?? [])
              .map((id) => metas.find((m) => m.id === id))
              .filter((m): m is TabMeta => m !== undefined);
            const activeMeta = paneMetas.find((m) => m.id === pt?.active);
            const paneCount = countPanes(splitLayout.root);

            return (
              <div
                key={paneId}
                className={cn(
                  'flex h-full min-h-0 flex-col bg-sidebar transition-shadow',
                  dragPaneId === paneId && 'ring-2 ring-primary ring-inset',
                )}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes(DEVICE_DRAG_MIME)) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    if (dragPaneId !== paneId) setDragPaneId(paneId);
                  }
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget === e.target && dragPaneId === paneId) setDragPaneId(null);
                }}
                onDrop={(e) => {
                  setDragPaneId(null);
                  const rawId = e.dataTransfer.getData(DEVICE_DRAG_MIME);
                  if (!rawId) return;
                  e.preventDefault();
                  const numId = Number(rawId);
                  const target =
                    (devices ?? []).find((d) => d.id === numId) ||
                    (device.id === numId ? device : null);
                  if (!target) return;
                  if (e.shiftKey) {
                    const res = splitPane(splitLayout, paneId, 'right');
                    if (res.newPaneId) {
                      setSplitLayout(res.layout);
                      createTab(target, res.newPaneId);
                      return;
                    }
                  }
                  createTab(target, paneId);
                }}
                onPointerDown={() => {
                  if (focusedPaneRef.current !== paneId) {
                    setSplitLayout((l) => setFocus(l, paneId));
                  }
                }}
              >
                {/* RDev Pane Tab Strip */}
                <div
                  className={cn(
                    'flex h-11 shrink-0 items-center gap-1 border-b bg-background px-2 text-xs select-none',
                    paneCount > 1 && paneId === focusedPane
                      ? 'border-b-primary'
                      : 'border-b-border-seam',
                  )}
                >
                  <div className="scrollbar-none flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                    {paneMetas.map((m, idx) => (
                      <div
                        key={m.id}
                        className={cn(
                          'flex h-7 min-w-0 max-w-52 shrink-0 items-center gap-1 rounded-md pr-1',
                          m.id === pt?.active
                            ? 'bg-state-active text-foreground'
                            : 'text-muted-foreground hover:bg-state-hover',
                        )}
                      >
                        <button
                          type="button"
                          aria-pressed={m.id === pt?.active}
                          title={`${m.label} (${m.cols}×${m.rows})`}
                          onClick={() => activateTab(paneId, m.id)}
                          className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-2"
                        >
                          <span
                            className={cn(
                              'size-1.5 shrink-0 rounded-full',
                              m.status === 'connected'
                                ? 'bg-success'
                                : m.status === 'connecting'
                                  ? 'bg-warning'
                                  : 'bg-destructive',
                            )}
                          />
                          <span className="max-w-[140px] truncate">
                            {m.label}
                            {paneMetas.length > 1 ? ` #${idx + 1}` : ''}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`关闭终端 ${m.label}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            closeTab(m.id);
                          }}
                          className="cursor-pointer rounded-sm p-0.5 leading-none text-muted-foreground hover:bg-destructive/10 hover:text-destructive-text"
                        >
                          <Icon name="close" size={12} />
                        </button>
                      </div>
                    ))}

                    <Tooltip label="新建终端标签">
                      <button
                        type="button"
                        aria-label="新建终端标签"
                        onClick={() => createTab(device, paneId)}
                        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                      >
                        <Icon name="plus" size={14} />
                      </button>
                    </Tooltip>
                  </div>

                  {/* Right pane controls: dims + clear + reconnect + split right/down + close pane */}
                  <div className="flex shrink-0 items-center gap-0.5">
                    {activeMeta && (
                      <span className="mr-1.5 hidden font-mono text-2xs text-muted-foreground tabular-nums sm:inline">
                        {activeMeta.cols}×{activeMeta.rows}
                      </span>
                    )}
                    {activeMeta && (
                      <>
                        <Tooltip label="缩小字号">
                          <button
                            type="button"
                            aria-label="缩小字号"
                            onClick={() => adjustFontSize(-1)}
                            className="inline-flex h-7 cursor-pointer items-center rounded-md px-1.5 font-mono text-2xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                          >
                            A-
                          </button>
                        </Tooltip>
                        <Tooltip label="放大字号">
                          <button
                            type="button"
                            aria-label="放大字号"
                            onClick={() => adjustFontSize(1)}
                            className="inline-flex h-7 cursor-pointer items-center rounded-md px-1.5 font-mono text-2xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                          >
                            A+
                          </button>
                        </Tooltip>
                        <Tooltip label="清屏">
                          <button
                            type="button"
                            aria-label="清屏"
                            onClick={() => {
                              const tab = tabsRef.current.get(activeMeta.id);
                              tab?.term.clear();
                              tab?.term.focus();
                            }}
                            className="inline-flex h-7 cursor-pointer items-center rounded-md px-2 text-2xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                          >
                            清屏
                          </button>
                        </Tooltip>
                        <Tooltip label="重新连接">
                          <button
                            type="button"
                            aria-label="重新连接"
                            onClick={() => {
                              const tab = tabsRef.current.get(activeMeta.id);
                              if (tab) {
                                tab.term.reset();
                                void connectTab(tab);
                              }
                            }}
                            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                          >
                            <Icon name="refresh" size={13} />
                          </button>
                        </Tooltip>
                      </>
                    )}
                    <Tooltip label="向右分屏">
                      <button
                        type="button"
                        aria-label="向右分屏"
                        disabled={paneCount >= MAX_TERMINAL_PANES}
                        onClick={() => splitCurrentPane(paneId, 'right')}
                        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:opacity-40"
                      >
                        <Icon name="splitRight" size={14} />
                      </button>
                    </Tooltip>
                    <Tooltip label="向下分屏">
                      <button
                        type="button"
                        aria-label="向下分屏"
                        disabled={paneCount >= MAX_TERMINAL_PANES}
                        onClick={() => splitCurrentPane(paneId, 'bottom')}
                        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:opacity-40"
                      >
                        <Icon name="splitBottom" size={14} />
                      </button>
                    </Tooltip>
                    {paneCount > 1 && (
                      <Tooltip label="关闭分屏">
                        <button
                          type="button"
                          aria-label="关闭分屏"
                          onClick={() => closePane(paneId)}
                          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive-text"
                        >
                          <Icon name="close" size={14} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                </div>

                {activeMeta?.error && (
                  <div className="border-b border-border-seam bg-surface-destructive px-3 py-1.5 text-xs text-destructive-text">
                    {activeMeta.error}
                  </div>
                )}

                <div
                  data-terminal-canvas=""
                  className="relative min-h-0 flex-1 bg-sidebar"
                  onClick={() => {
                    if (activeMeta) tabsRef.current.get(activeMeta.id)?.term.focus();
                  }}
                >
                  <LeafHost
                    leafId={paneId}
                    hostsRef={leafHostsRef}
                    onResize={handleLeafResize}
                  />
                  {activeMeta?.status === 'connecting' && (
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-sidebar/75 px-4 text-center text-xs text-muted-foreground backdrop-blur-[1px]">
                      <Icon name="terminal" size={20} className="animate-pulse opacity-80" />
                      <span>正在连接受控端并启动 Shell 会话…</span>
                    </div>
                  )}
                  {!activeMeta && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center text-xs text-muted-foreground">
                      <span>{online ? '当前分屏暂无活动终端' : '设备当前离线'}</span>
                      <button
                        type="button"
                        onClick={() => createTab(device, paneId)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-state-hover"
                      >
                        <Icon name="plus" size={13} />
                        <span>新建终端</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          }}
        />
        <div ref={parkingRef} className="hidden" aria-hidden="true" />
      </div>

      {/* RDev Mobile Helper Keys Bar */}
      <div className="scrollbar-none hidden shrink-0 gap-1.5 overflow-x-auto border-t border-border-seam bg-sidebar px-2 py-1.5 max-md:flex">
        {MOBILE_KEYS.map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={() => sendToFocusedTab(k.key)}
            className="min-h-[32px] min-w-10 shrink-0 cursor-pointer rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground"
          >
            {k.label}
          </button>
        ))}
      </div>
    </Shell>
  );
}
