import { Fragment, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import {
  answerAgentAsk,
  approveAgentTool,
  compactAgentThread,
  createAgentThread,
  deleteAgentThread,
  getAgentStatus,
  getAgentThread,
  listAgentThreads,
  steerAgentThread,
  stopAgentThread,
  streamAgentChat,
  streamAgentLive,
  updateAgentThread,
  type AgentImageAttachment,
  type AgentMessage,
  type AgentPermMode,
  type AgentStreamEvent,
  type AgentThread,
  type AgentToolCall,
} from '../../api/agent';
import { getDevice, getDevices } from '../../api/operations';
import { overlayDeviceStatuses } from '../devices/status-stream';
import { useDeviceStatus } from '../devices/use-device-status';
import { OsIcon } from '../../components/bb/os-icon';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Feedback,
  Icon,
  type IconName,
  Input,
  PanelLoadingSkeleton,
  PendingRows,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  appToast,
} from '../../components/ui';
import {
  ApprovalCard,
  AskCard,
  ContextWindowIndicator,
  MessageActionBar,
  ScrollToBottomButton,
  ThreadRenameInput,
  TodoCard,
  TurnView,
  agentT,
  copyText,
  dispatchSlashCommand,
  matchSlashCommand,
  useComposerAutosize,
  type ApprovalItem,
  type AskItem,
  type ExecutableSlashCommand,
  type TodoItem,
  type ToolItem,
  type TurnItem,
} from './rdev';
import './rdev/styles/agent-rdev.css';

const DesktopWorkspace = lazy(() =>
  import('../devices/DesktopWorkspace').then((m) => ({ default: m.DesktopWorkspace })),
);
const TerminalWorkspace = lazy(() =>
  import('../devices/TerminalWorkspace').then((m) => ({ default: m.TerminalWorkspace })),
);
const FilesWorkspace = lazy(() =>
  import('../devices/FilesWorkspace').then((m) => ({ default: m.FilesWorkspace })),
);
const DeviceTelemetryMonitor = lazy(() =>
  import('../devices/DeviceTelemetryMonitor').then((m) => ({ default: m.DeviceTelemetryMonitor })),
);

type RightPanelTab = 'desktop' | 'terminal' | 'files' | 'telemetry' | null;

const SIDEBAR_MIN_WIDTH = 240;
const SIDEBAR_MAX_WIDTH = 460;
const SIDEBAR_DEFAULT_WIDTH = 280;

const PERM_MODES: Array<{
  mode: AgentPermMode;
  label: string;
  hint: string;
  icon: IconName;
}> = [
  { mode: 'auto', label: '完全访问', hint: '本轮及后续执行的工具调用自动批准', icon: 'unlock' },
  { mode: 'ask', label: '写操作需批准', hint: '危险工具执行前询问', icon: 'folderEdit' },
  { mode: 'ask_all', label: '始终询问', hint: '每次工具调用都询问', icon: 'securityCheck' },
];

type SlashCommand = ExecutableSlashCommand & {
  label: string;
  desc: string;
  icon: IconName;
};

interface ThreadGroup {
  key: string;
  label: string;
  online: boolean;
  osName?: string;
  threads: AgentThread[];
}

function parseToolCalls(raw?: string): AgentToolCall[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map((item: Record<string, unknown>, idx: number) => {
      const fn =
        item && typeof item.function === 'object' && item.function !== null
          ? (item.function as Record<string, unknown>)
          : null;
      const name =
        typeof item?.name === 'string'
          ? item.name
          : typeof fn?.name === 'string'
            ? fn.name
            : '';
      const rawArgs = item?.arguments ?? fn?.arguments;
      const args =
        typeof rawArgs === 'string'
          ? rawArgs
          : rawArgs !== undefined
            ? JSON.stringify(rawArgs)
            : '{}';
      return {
        id: typeof item?.id === 'string' && item.id ? item.id : `call_${idx}`,
        name,
        arguments: args,
      };
    });
  } catch {
    return [];
  }
}

/** Converts persisted flat DB messages into rdev-style User Bubbles + grouped Assistant TurnItems. */
type DisplayEntry =
  | { kind: 'user'; id: number; text: string; createdAt?: string }
  | { kind: 'turn'; turn: TurnItem };

function buildTranscript(messages: AgentMessage[]): DisplayEntry[] {
  const toolResultByCallId = new Map<string, AgentMessage>();
  for (const m of messages) {
    if (m.role === 'tool' && m.toolCallId) {
      toolResultByCallId.set(m.toolCallId, m);
    }
  }

  const out: DisplayEntry[] = [];
  let currentTurn: TurnItem | null = null;
  let keySeq = 1;

  const flushTurn = () => {
    if (currentTurn) {
      out.push({ kind: 'turn', turn: currentTurn });
      currentTurn = null;
    }
  };

  for (const m of messages) {
    if (m.role === 'tool') continue;
    if (m.role === 'user') {
      flushTurn();
      out.push({ kind: 'user', id: m.id, text: m.content, createdAt: m.createdAt });
      continue;
    }
    if (m.role === 'assistant') {
      if (!currentTurn) {
        currentTurn = {
          kind: 'turn',
          key: keySeq++,
          messageId: String(m.id),
          text: '',
          reasoning: '',
          streaming: false,
          streamingReasoning: false,
          tools: [],
          time: m.createdAt ? new Date(m.createdAt).getTime() : undefined,
        };
      }
      if (m.reasoning) {
        currentTurn.reasoning = currentTurn.reasoning
          ? `${currentTurn.reasoning}\n${m.reasoning}`
          : m.reasoning;
      }
      const calls = parseToolCalls(m.toolCallsJson);
      for (const tc of calls) {
        const res = toolResultByCallId.get(tc.id);
        currentTurn.tools.push({
          id: tc.id,
          name: tc.name,
          args: tc.arguments || '{}',
          summary: '',
          result: res?.content ?? '',
          diff: '',
          done: true,
          isError: Boolean(res?.isError),
        });
      }
      if (m.content) {
        currentTurn.text = currentTurn.text ? `${currentTurn.text}\n\n${m.content}` : m.content;
      }
    }
  }
  flushTurn();
  return out;
}

export function AgentWorkspacePage() {
  const { session } = useSession();
  const { isSuper } = useAccess();
  const qc = useQueryClient();
  const token = session?.token ?? '';

  const statusQuery = useQuery({
    queryKey: ['ops-agent-status'],
    enabled: Boolean(token),
    queryFn: ({ signal }) => getAgentStatus(token, signal),
  });

  const threadsQuery = useQuery({
    queryKey: ['ops-agent-threads'],
    enabled: Boolean(token && statusQuery.data?.enabled),
    queryFn: ({ signal }) => listAgentThreads(token, signal),
    refetchInterval: 5000,
  });

  const devicesQuery = useQuery({
    queryKey: ['ops-agent-devices'],
    enabled: Boolean(token && statusQuery.data?.enabled),
    queryFn: ({ signal }) =>
      getDevices(token, { page: 1, pageSize: 200, name: '', status: '', groupId: '' }, signal),
  });

  const baselineDevices = devicesQuery.data?.list ?? [];
  const liveStatuses = useDeviceStatus(
    devicesQuery.isError || !statusQuery.data?.enabled ? undefined : token || undefined,
    'ops-agent',
    baselineDevices.map((d) => d.id),
  );
  const devices = useMemo(
    () => overlayDeviceStatuses(baselineDevices, liveStatuses),
    [baselineDevices, liveStatuses],
  );

  // Sidebar & thread state
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 767px)').matches);
  const [sidebarOpen, setSidebarOpen] = useState(() => !window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    const onChange = () => {
      setNarrow(query.matches);
      setSidebarOpen(!query.matches);
    };
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    }
    query.addListener(onChange);
    return () => query.removeListener(onChange);
  }, []);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem('auroraops.agent.sidebarWidth'));
      if (saved >= SIDEBAR_MIN_WIDTH && saved <= SIDEBAR_MAX_WIDTH) return saved;
    } catch {
      /* ignore */
    }
    return SIDEBAR_DEFAULT_WIDTH;
  });
  const [sidebarSearchOpen, setSidebarSearchOpen] = useState(false);
  const [threadSearch, setThreadSearch] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [searchParams, setSearchParams] = useSearchParams();
  const parsedThreadId = Number(searchParams.get('thread'));
  const activeThreadId = Number.isSafeInteger(parsedThreadId) && parsedThreadId > 0 ? parsedThreadId : null;
  const setActiveThreadId = useCallback((id: number | null, replace = false) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (id) next.set('thread', String(id));
      else next.delete('thread');
      return next;
    }, { replace });
  }, [setSearchParams]);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; title: string } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ id: number; title: string } | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [managementError, setManagementError] = useState('');
  const [copiedUserId, setCopiedUserId] = useState<number | null>(null);

  // Multi-device scope state ([] = 全部设备)
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<number[]>([]);
  const [devicePickerOpen, setDevicePickerOpen] = useState(false);
  const [deviceSearch, setDeviceSearch] = useState('');
  const pickerRef = useRef<HTMLDivElement | null>(null);

  // Right dockable panel (rdev style: Desktop / Terminal / Files / Telemetry + drag resize + full width)
  const [rightTab, setRightTab] = useState<RightPanelTab>(null);
  const [panelDeviceId, setPanelDeviceId] = useState<number>(0);
  const [panelFull, setPanelFull] = useState(false);
  const panelExpanded = panelFull || (narrow && rightTab !== null);
  const [panelWidthPct, setPanelWidthPct] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('auroraops.agent.panelWidthPct'));
      if (saved >= 28 && saved <= 72) return saved;
    } catch {
      /* ignore */
    }
    return 46;
  });
  const containerRef = useRef<HTMLDivElement | null>(null);

  const startSidebarResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    let nextWidth = sidebarWidth;
    const onMove = (ev: PointerEvent) => {
      nextWidth = Math.max(
        SIDEBAR_MIN_WIDTH,
        Math.min(SIDEBAR_MAX_WIDTH, startWidth + ev.clientX - startX),
      );
      setSidebarWidth(nextWidth);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        window.localStorage.setItem('auroraops.agent.sidebarWidth', String(nextWidth));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startPanelResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const onMove = (ev: PointerEvent) => {
      const rightPx = rect.right - ev.clientX;
      const pct = Math.max(28, Math.min(72, (rightPx / rect.width) * 100));
      setPanelWidthPct(pct);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        window.localStorage.setItem('auroraops.agent.panelWidthPct', String(Math.round(panelWidthPct)));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Composer & live rdev TurnItem state
  const [input, setInput] = useState('');
  const [reasoningOverride, setReasoningOverride] = useState<string>('default');
  const [permMode, setPermMode] = useState<AgentPermMode>('ask');
  const [images, setImages] = useState<AgentImageAttachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [scopeSaving, setScopeSaving] = useState(false);
  const scopeSavingRef = useRef(false);
  const creatingForSendRef = useRef(false);
  const draftsRef = useRef(new Map<number | null, { input: string; images: AgentImageAttachment[] }>());
  const draftThreadRef = useRef(activeThreadId);
  const [compacting, setCompacting] = useState(false);
  const [liveUserMsg, setLiveUserMsg] = useState<string | null>(null);
  const [liveTurn, setLiveTurn] = useState<TurnItem | null>(null);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [asks, setAsks] = useState<AskItem[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const streamThreadRef = useRef<number | null>(null);
  const liveAttachedRef = useRef<number | null>(null);
  const applyAgentEventRef = useRef<(ev: AgentStreamEvent) => void>(() => {});
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [scrollAtBottom, setScrollAtBottom] = useState(true);
  const [composerError, setComposerError] = useState('');
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);

  const threads = threadsQuery.data?.list ?? [];
  const filteredThreads = useMemo(() => {
    const kw = threadSearch.trim().toLowerCase();
    if (!kw) return threads;
    return threads.filter((t) => {
      const ids = t.deviceIds?.length ? t.deviceIds : t.deviceId ? [t.deviceId] : [];
      const deviceText = ids
        .map((id) => {
          const d = devices.find((item) => item.id === id);
          return d ? `${d.name} ${d.ip}` : String(id);
        })
        .join(' ');
      return (
        (t.title || '').toLowerCase().includes(kw) ||
        String(t.id).includes(kw) ||
        deviceText.toLowerCase().includes(kw)
      );
    });
  }, [threads, threadSearch, devices]);

  const threadGroups = useMemo<ThreadGroup[]>(() => {
    const groups = new Map<string, ThreadGroup>();
    for (const thread of filteredThreads) {
      const ids = thread.deviceIds?.length ? thread.deviceIds : thread.deviceId ? [thread.deviceId] : [];
      const key = ids.length === 0 ? 'all' : String(ids[0]);
      const device = key === 'all' ? undefined : devices.find((d) => d.id === ids[0]);
      let group = groups.get(key);
      if (!group) {
        group = {
          key,
          label: key === 'all' ? '全部设备' : device ? device.name : `设备 #${ids[0]}`,
          online: key === 'all' ? devices.some((d) => d.online) : Boolean(device?.online),
          osName: device?.osName,
          threads: [],
        };
        groups.set(key, group);
      }
      group.threads.push(thread);
    }
    return [...groups.values()].sort((a, b) => {
      if (a.key === 'all') return -1;
      if (b.key === 'all') return 1;
      return Number(b.online) - Number(a.online) || a.label.localeCompare(b.label);
    });
  }, [filteredThreads, devices]);

  useComposerAutosize(composerRef, input);

  useEffect(() => {
    if (!devicePickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setDevicePickerOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [devicePickerOpen]);

  useEffect(() => {
    if (activeThreadId === null && threads.length > 0) {
      setActiveThreadId(threads[0].id, true);
      const ids = threads[0].deviceIds?.length
        ? threads[0].deviceIds
        : threads[0].deviceId
          ? [threads[0].deviceId]
          : [];
      setSelectedDeviceIds(ids);
    }
  }, [activeThreadId, threads, setActiveThreadId]);

  const threadDetailQuery = useQuery({
    queryKey: ['ops-agent-thread', activeThreadId],
    enabled: Boolean(token && statusQuery.data?.enabled && activeThreadId),
    queryFn: ({ signal }) => getAgentThread(token, activeThreadId!, signal),
  });

  useEffect(() => {
    const th = threadDetailQuery.data?.thread;
    if (!th || th.id !== activeThreadId || scopeSavingRef.current) return;
    const ids = th.deviceIds?.length ? th.deviceIds : th.deviceId ? [th.deviceId] : [];
    setSelectedDeviceIds(ids);
  }, [threadDetailQuery.data?.thread, activeThreadId]);

  // Switching threads only detaches the local SSE listener; the server-owned
  // run keeps executing in the background.
  useEffect(() => {
    const previous = streamThreadRef.current;
    if (previous !== null && previous !== activeThreadId) {
      abortRef.current?.abort();
      abortRef.current = null;
      liveAttachedRef.current = null;
      setStreaming(false);
      setReconnecting(false);
      setLiveUserMsg(null);
      setLiveTurn(null);
      setTodos([]);
      setApprovals([]);
      setAsks([]);
    }
    streamThreadRef.current = activeThreadId;
  }, [activeThreadId]);

  useEffect(() => {
    if (draftThreadRef.current !== activeThreadId) {
      draftsRef.current.set(draftThreadRef.current, { input, images });
      const draft = draftsRef.current.get(activeThreadId);
      setInput(draft?.input ?? '');
      setImages(draft?.images ?? []);
      setComposerError('');
      draftThreadRef.current = activeThreadId;
    }
  }, [activeThreadId, input, images]);

  useEffect(() => () => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const settleStream = useCallback(async (tid: number, controller: AbortController) => {
    const isCurrent = () => !controller.signal.aborted && abortRef.current === controller && streamThreadRef.current === tid;
    let delay = 1000;
    while (isCurrent()) {
      try {
        const detail = await getAgentThread(token, tid, controller.signal);
        if (!isCurrent()) return;
        qc.setQueryData(['ops-agent-thread', tid], detail);
        if (detail.running) {
          setReconnecting(true);
          await new Promise((resolve) => window.setTimeout(resolve, delay));
          if (!isCurrent()) return;
        } else {
          setReconnecting(false);
          setLiveUserMsg(null);
          setLiveTurn(null);
          setApprovals([]);
          setAsks([]);
        }
        abortRef.current = null;
        liveAttachedRef.current = null;
        setStreaming(false);
        void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
        return;
      } catch {
        if (!isCurrent()) return;
        setReconnecting(true);
        await new Promise((resolve) => window.setTimeout(resolve, delay));
        delay = Math.min(delay * 2, 30000);
      }
    }
  }, [qc, token]);

  // A permission choice must not carry over to another conversation.
  useEffect(() => {
    setPermMode('ask');
  }, [activeThreadId]);

  // Once a thread is observed idle, allow a future run to be attached again.
  useEffect(() => {
    if (!streaming && threadDetailQuery.data?.running === false) {
      liveAttachedRef.current = null;
    }
  }, [streaming, threadDetailQuery.data?.running]);

  // After a refresh or navigation back, reattach to a run that is still
  // executing server-side. The server replays buffered events from the turn
  // start, then continues streaming live frames.
  useEffect(() => {
    if (!token || !activeThreadId) return;
    if (threadDetailQuery.data?.thread?.id !== activeThreadId) return;
    if (!threadDetailQuery.data?.running) return;
    if (streaming) return;
    if (liveAttachedRef.current === activeThreadId) return;

    const tid = activeThreadId;
    liveAttachedRef.current = tid;
    streamThreadRef.current = tid;
    const controller = new AbortController();
    abortRef.current = controller;
    const startTime = Date.now();
    setStreaming(true);
    setTodos([]);
    setApprovals([]);
    setAsks([]);
    setLiveUserMsg(null);
    setLiveTurn({
      kind: 'turn',
      key: startTime,
      text: '',
      reasoning: '',
      streaming: true,
      streamingReasoning: false,
      tools: [],
      time: startTime,
    });

    void (async () => {
      try {
        await streamAgentLive(token, tid, (ev) => {
          if (abortRef.current === controller && !controller.signal.aborted) {
            setReconnecting(false);
            applyAgentEventRef.current(ev);
          }
        }, controller.signal);
      } catch {
        if (abortRef.current === controller && !controller.signal.aborted) setReconnecting(true);
      } finally {
        await settleStream(tid, controller);
      }
    })();
  }, [
    activeThreadId,
    settleStream,
    streaming,
    threadDetailQuery.data?.running,
    threadDetailQuery.data?.thread?.id,
    token,
  ]);

  const effectivePanelDeviceId = useMemo(() => {
    if (panelDeviceId && devices.some((d) => d.id === panelDeviceId) && (selectedDeviceIds.length === 0 || selectedDeviceIds.includes(panelDeviceId))) return panelDeviceId;
    if (selectedDeviceIds.length > 0) return selectedDeviceIds[0];
    const onlineFirst = devices.find((d) => d.online);
    return onlineFirst?.id ?? devices[0]?.id ?? 0;
  }, [panelDeviceId, selectedDeviceIds, devices]);

  const panelDeviceRow = useMemo(
    () => devices.find((d) => d.id === effectivePanelDeviceId),
    [devices, effectivePanelDeviceId],
  );

  const panelDeviceDetailQuery = useQuery({
    queryKey: ['ops-agent-panel-device', effectivePanelDeviceId],
    enabled: Boolean(token && rightTab && effectivePanelDeviceId > 0),
    queryFn: ({ signal }) => getDevice(token, String(effectivePanelDeviceId), signal),
  });

  useEffect(() => {
    setScrollAtBottom(true);
  }, [activeThreadId]);

  useEffect(() => {
    const el = transcriptRef.current;
    if (!el || !scrollAtBottom) return;
    el.scrollTop = el.scrollHeight;
  }, [
    threadDetailQuery.data?.messages?.length,
    liveTurn?.text,
    liveTurn?.reasoning,
    liveTurn?.tools.length,
    liveUserMsg,
    scrollAtBottom,
  ]);

  const createMut = useMutation({
    mutationFn: () => createAgentThread(token, { title: '新对话', deviceIds: selectedDeviceIds }),
    onSuccess: (thread) => {
      void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
      setActiveThreadId(thread.id);
      if (narrow) setSidebarOpen(false);
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '创建对话失败'),
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) => deleteAgentThread(token, id),
    onSuccess: (_, id) => {
      void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
      if (activeThreadId === id) {
        setActiveThreadId(threads.find((thread) => thread.id !== id)?.id ?? null, true);
      }
      setDeleteTarget(null);
      appToast.success('已删除对话');
    },
    onError: (err) => {
      setManagementError(err instanceof Error ? err.message : '删除对话失败');
    },
  });

  const persistSelectedDevices = async (nextIds: number[]) => {
    if (streaming || scopeSavingRef.current) {
      appToast.error('请等待当前执行或设备范围更新完成');
      return false;
    }
    const tid = activeThreadId;
    if (tid) {
      scopeSavingRef.current = true;
      setScopeSaving(true);
      try {
        const updated = await updateAgentThread(token, tid, { deviceIds: nextIds });
        qc.setQueryData(['ops-agent-thread', tid], (old: Awaited<ReturnType<typeof getAgentThread>> | undefined) => old ? { ...old, thread: updated } : old);
        void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '更新设备范围失败');
        return false;
      } finally {
        scopeSavingRef.current = false;
        setScopeSaving(false);
      }
      if (streamThreadRef.current !== tid) return false;
    }
    setSelectedDeviceIds(nextIds);
    if (nextIds.length > 0 && !nextIds.includes(panelDeviceId)) setPanelDeviceId(nextIds[0]);
    return true;
  };

  const toggleDeviceId = (id: number) => {
    const exists = selectedDeviceIds.includes(id);
    const next = exists ? selectedDeviceIds.filter((x) => x !== id) : [...selectedDeviceIds, id];
    void persistSelectedDevices(next);
  };

  const renameThread = (id: number, rawTitle: string): boolean => {
    const title = rawTitle.trim();
    if (!token || !title) return false;
    setRenamingId(null);
    setManagementError('');
    void updateAgentThread(token, id, { title })
      .then(() => {
        void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
        void qc.invalidateQueries({ queryKey: ['ops-agent-thread', id] });
      })
      .catch((err) => {
        setManagementError(err instanceof Error ? err.message : '重命名失败');
        appToast.error(err instanceof Error ? err.message : '重命名失败');
      });
    return true;
  };

  const submitRenameDialog = () => {
    if (!renameTarget) return;
    if (renameThread(renameTarget.id, renameInput)) {
      setRenameTarget(null);
    }
  };

  const handleStop = () => {
    if (activeThreadId && token) {
      void stopAgentThread(token, activeThreadId).catch((err) => {
        appToast.error(err instanceof Error ? err.message : '停止执行失败');
      });
    }
  };

  const handleCompact = async (instructions = '') => {
    if (!activeThreadId || !token || compacting || streaming) return;
    setCompacting(true);
    try {
      const res = await compactAgentThread(token, activeThreadId, instructions);
      appToast.success(`已压缩上下文（${res.beforeCount} → ${res.afterCount} 条记录）`);
      void qc.invalidateQueries({ queryKey: ['ops-agent-thread', activeThreadId] });
      void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '压缩上下文失败');
    } finally {
      setCompacting(false);
    }
  };

  const attachImageFiles = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (arr.length === 0) return;
    const next: AgentImageAttachment[] = [];
    for (const file of arr.slice(0, 4)) {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const comma = dataUrl.indexOf(',');
      if (comma > 0) {
        next.push({
          name: file.name || 'screenshot.png',
          mime: file.type || 'image/png',
          data: dataUrl.slice(comma + 1),
          previewUrl: dataUrl,
        });
      }
    }
    setImages((prev) => [...prev, ...next].slice(0, 4));
  };

  const slashCommands = useMemo<SlashCommand[]>(
    () => [
      {
        name: 'new',
        aliases: ['reset'],
        label: '新建对话',
        desc: '开始一个新的会话',
        icon: 'plus',
        run: () => {
          createMut.mutate();
          return true;
        },
      },
      {
        name: 'compact',
        allowArgs: true,
        label: '压缩上下文',
        desc: '压缩当前会话的历史上下文，可附带保留指令',
        icon: 'sort',
        run: (arg) => {
          void handleCompact(arg);
          return true;
        },
      },
      {
        name: 'stop',
        runningOnly: true,
        label: '停止执行',
        desc: '中止当前正在运行的轮次',
        icon: 'close',
        run: () => {
          handleStop();
          return true;
        },
      },
      {
        name: 'all',
        label: '全部设备',
        desc: '将作用范围切换为全部设备',
        icon: 'device',
        run: () => {
          void persistSelectedDevices([]).then((ok) => { if (ok) appToast.success('已切换为「全部设备」模式'); });
          return true;
        },
      },
      {
        name: 'online',
        label: '在线设备',
        desc: '仅选择当前在线的设备',
        icon: 'signal',
        run: () => {
          const onlineIds = devices.filter((d) => d.online).map((d) => d.id);
          if (onlineIds.length === 0) {
            appToast.error('当前没有在线设备');
            return false;
          }
          void persistSelectedDevices(onlineIds).then((ok) => { if (ok) appToast.success(`已选中全部 ${onlineIds.length} 台在线设备`); });
          return true;
        },
      },
    ],
    [createMut, devices, activeThreadId, compacting, streaming, handleCompact, handleStop, persistSelectedDevices],
  );

  const slashQuery = (() => {
    const match = /^\/([a-z]*)$/i.exec(input);
    return match ? match[1].toLowerCase() : null;
  })();
  const slashFiltered = useMemo(
    () =>
      slashQuery === null
        ? []
        : slashCommands.filter(
            (command) =>
              (command.name.startsWith(slashQuery) ||
                command.aliases?.some((alias) => alias.startsWith(slashQuery))) &&
              (!command.runningOnly || streaming),
          ),
    [slashCommands, slashQuery, streaming],
  );
  const slashOpen =
    slashQuery !== null && !slashDismissed && slashFiltered.length > 0 && images.length === 0;

  useEffect(() => {
    setSlashIndex(0);
    setSlashDismissed(false);
  }, [slashQuery]);

  const acceptSlash = (command: SlashCommand) => {
    if (command.allowArgs) {
      setInput(`/${command.name} `);
      setSlashDismissed(true);
      composerRef.current?.focus();
      return;
    }
    if (command.run('')) {
      setInput('');
      setComposerError('');
      setSlashDismissed(true);
    }
  };

  const handleAddToChat = (quoted: string) => {
    const snippet = quoted
      .split('\n')
      .slice(0, 6)
      .map((line) => `> ${line}`)
      .join('\n');
    setInput((prev) => (prev ? `${prev}\n${snippet}\n` : `${snippet}\n`));
  };

  const applyAgentEvent = useCallback((ev: AgentStreamEvent) => {
    const now = Date.now();
    if (ev.type === 'todo' && Array.isArray(ev.todos)) {
      setTodos(ev.todos);
      return;
    }
    if (ev.type === 'user_message') {
      setLiveUserMsg(ev.text || '');
      return;
    }
    if (ev.type === 'approval_request') {
      setApprovals((prev) => {
        if (prev.some((a) => a.id === ev.id)) return prev;
        return [
          ...prev,
          {
            kind: 'approval',
            key: now,
            id: ev.id,
            name: ev.name,
            args: ev.args || '{}',
            summary: ev.summary || '',
            state: 'pending',
          },
        ];
      });
      return;
    }
    if (ev.type === 'approval_resolved') {
      setApprovals((prev) => prev.filter((a) => a.id !== ev.id));
      return;
    }
    if (ev.type === 'ask_request') {
      setAsks((prev) => {
        if (prev.some((a) => a.id === ev.id)) return prev;
        return [
          ...prev,
          {
            kind: 'ask',
            key: now,
            id: ev.id,
            question: ev.question,
            options: ev.options ?? [],
            answer: null,
          },
        ];
      });
      return;
    }
    if (ev.type === 'ask_resolved') {
      setAsks((prev) => prev.filter((a) => a.id !== ev.id));
      return;
    }
    setLiveTurn((prev) => {
      if (!prev) return prev;
      switch (ev.type) {
        case 'reasoning':
          return {
            ...prev,
            reasoning: prev.reasoning + (ev.delta || ''),
            streamingReasoning: true,
            reasoningStartedAt: prev.reasoningStartedAt ?? now,
          };
        case 'text_delta':
          return {
            ...prev,
            text: prev.text + (ev.delta || ''),
            streamingReasoning: false,
            reasoningEndedAt:
              prev.reasoningStartedAt && !prev.reasoningEndedAt ? now : prev.reasoningEndedAt,
          };
        case 'tool_start': {
          const nextTool: ToolItem = {
            id: ev.id,
            name: ev.name,
            args: ev.args || '{}',
            summary: ev.summary || '',
            result: '',
            diff: '',
            done: false,
            isError: false,
            startedAt: now,
          };
          return {
            ...prev,
            streamingReasoning: false,
            reasoningEndedAt:
              prev.reasoningStartedAt && !prev.reasoningEndedAt ? now : prev.reasoningEndedAt,
            tools: [...prev.tools, nextTool],
          };
        }
        case 'tool_end':
          return {
            ...prev,
            tools: prev.tools.map((item) =>
              item.id === ev.id
                ? {
                    ...item,
                    result: ev.result,
                    diff: ev.diff || item.diff,
                    isError: Boolean(ev.isError),
                    done: true,
                    doneAt: now,
                  }
                : item,
            ),
          };
        case 'done':
          return {
            ...prev,
            streaming: false,
            streamingReasoning: false,
            endedAt: now,
          };
        default:
          return prev;
      }
    });
    if (ev.type === 'error') {
      appToast.error(ev.message || '智能体执行出错');
    }
  }, []);
  applyAgentEventRef.current = applyAgentEvent;

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if ((!text && images.length === 0) || !token || scopeSaving || creatingForSendRef.current) return;
    if (activeThreadId && threadDetailQuery.data?.thread?.id !== activeThreadId) {
      setComposerError('请等待会话加载完成');
      return;
    }
    if (reconnecting) {
      setComposerError('正在恢复执行连接，请稍候');
      return;
    }
    setComposerError('');

    if (
      !overrideText &&
      dispatchSlashCommand(
        text,
        slashCommands,
        streaming,
        () => {
          setInput('');
          setComposerError('');
        },
        (name, reason) =>
          setComposerError(
            reason === 'arguments'
              ? `/${name} 不接受参数`
              : `/${name} 仅在智能体执行中可用`,
          ),
      )
    ) {
      return;
    }

    const matched = matchSlashCommand(text, slashCommands);
    if (!overrideText && matched && images.length > 0) {
      setComposerError(`/${matched.command.name} 命令不支持同时附带图片`);
      return;
    }

    // Mid-turn steering: send guidance into the active turn instead of blocking!
    if (streaming && activeThreadId && text) {
      setInput('');
      try {
        await steerAgentThread(token, activeThreadId, text);
        appToast.success('已加入当前轮次引导队列');
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '发送引导失败');
      }
      return;
    }

    let tid = activeThreadId;
    if (!tid) {
      creatingForSendRef.current = true;
      try {
        const created = await createAgentThread(token, { title: '新对话', deviceIds: selectedDeviceIds });
        tid = created.id;
        setActiveThreadId(created.id);
        void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '创建会话失败');
        return;
      } finally {
        creatingForSendRef.current = false;
      }
    }

    const attachedImages = images.map(({ name, mime, data }) => ({ name, mime, data }));
    const startTime = Date.now();
    setInput('');
    setImages([]);
    setComposerError('');
    setScrollAtBottom(true);
    setStreaming(true);
    streamThreadRef.current = tid;
    liveAttachedRef.current = tid;
    setLiveUserMsg(text || `[图片 × ${attachedImages.length}]`);
    setTodos([]);
    setApprovals([]);
    setAsks([]);
    setLiveTurn({
      kind: 'turn',
      key: startTime,
      text: '',
      reasoning: '',
      streaming: true,
      streamingReasoning: false,
      tools: [],
      time: startTime,
    });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamAgentChat(
        token,
        tid,
        {
          message: text || '请分析我附带的图片',
          deviceIds: selectedDeviceIds,
          reasoningEffort: reasoningOverride === 'default' ? undefined : reasoningOverride,
          permMode,
          images: attachedImages.length > 0 ? attachedImages : undefined,
        },
        (ev) => {
          if (abortRef.current === controller && !controller.signal.aborted) applyAgentEventRef.current(ev);
        },
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        appToast.error(err instanceof Error ? err.message : '智能体请求失败');
      }
    } finally {
      await settleStream(tid, controller);
    }
  };

  const persistedMessages = threadDetailQuery.data?.messages ?? [];
  const transcript = useMemo(() => buildTranscript(persistedMessages), [persistedMessages]);
  const lastTurnKey = useMemo(() => {
    for (let i = transcript.length - 1; i >= 0; i--) {
      const entry = transcript[i];
      if (entry.kind === 'turn') return entry.turn.key;
    }
    return null;
  }, [transcript]);

  const filteredDevices = useMemo(() => {
    const kw = deviceSearch.trim().toLowerCase();
    const sorted = [...devices].sort((a, b) => Number(Boolean(b.online)) - Number(Boolean(a.online)));
    if (!kw) return sorted;
    return sorted.filter(
      (d) =>
        d.name.toLowerCase().includes(kw) ||
        (d.ip || '').toLowerCase().includes(kw) ||
        String(d.id).includes(kw),
    );
  }, [devices, deviceSearch]);

  if (statusQuery.isPending) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <PendingRows label="正在检查智能体服务状态" />
      </div>
    );
  }

  const st = statusQuery.data;
  if (!st?.enabled) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
        <Icon name="cpu" size={22} />
        <div className="text-base font-medium text-foreground">智能体功能当前未开启</div>
        <p className="max-w-md leading-6 whitespace-pre-wrap">
          为保证生产环境安全可控，智能体功能默认处于关闭状态。请由超级管理员前往「系统设置 → 智能体配置」开启总开关并配置大模型接入参数。
        </p>
        {isSuper && (
          <Link to="/settings/agent">
            <Button kind="primary">前往智能体配置</Button>
          </Link>
        )}
      </div>
    );
  }

  if (!st.configured) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
        <Icon name="alert" size={22} />
        <div className="text-base font-medium text-foreground">尚未配置大模型参数</div>
        <p className="max-w-md leading-6 whitespace-pre-wrap">
          智能体总开关已开启，但尚未填写 API Base URL 或模型名称。请先完成模型配置。
        </p>
        {isSuper && (
          <Link to="/settings/agent">
            <Button kind="primary">配置模型参数</Button>
          </Link>
        )}
      </div>
    );
  }

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null;
  const onlineCount = devices.filter((d) => d.online).length;
  const selectedDeviceLabel =
    selectedDeviceIds.length === 0
      ? `全部设备 (${onlineCount}/${devices.length} 在线)`
      : selectedDeviceIds.length === 1
        ? (() => {
            const d = devices.find((x) => x.id === selectedDeviceIds[0]);
            return d ? d.name : `设备 #${selectedDeviceIds[0]}`;
          })()
        : `已选 ${selectedDeviceIds.length} 台设备`;

  return (
    <div
      ref={containerRef}
      className="agent-workspace relative flex h-full min-h-0 w-full flex-1 overflow-hidden bg-background text-foreground"
    >
      {/* 1. Left Thread Sidebar (rdev ThreadSidebar layout) */}
      {sidebarOpen && !panelExpanded && (
        <>
          <button
            type="button"
            aria-label="关闭会话列表"
            className="absolute inset-0 z-10 border-0 bg-background/60 p-0 md:hidden"
            onClick={() => setSidebarOpen(false)}
          />
          <aside
            aria-label="会话列表"
            style={{ width: narrow ? "min(calc(100% - 48px), 360px)" : sidebarWidth }}
            className="flex shrink-0 flex-col overflow-hidden border-r border-border-seam bg-sidebar text-sidebar-foreground select-none max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-20 "
          >
            <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-1 border-b border-border-seam px-2 py-2">
              <button
                type="button"
                disabled={createMut.isPending}
                onClick={() => createMut.mutate()}
                className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md pr-0 pl-2 text-sm transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:cursor-default disabled:opacity-70"
              >
                <Icon name="messagePlus" className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-left">新对话</span>
              </button>
              <button
                type="button"
                aria-label="搜索会话"
                aria-expanded={sidebarSearchOpen}
                onClick={() => {
                  setSidebarSearchOpen((open) => {
                    if (open) setThreadSearch('');
                    return !open;
                  });
                }}
                className={`flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-sm transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring ${
                  sidebarSearchOpen ? 'bg-state-active' : ''
                }`}
              >
                <Icon name="search" className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    kind="quiet"
                    size="icon"
                    aria-label="会话列表操作"
                    className="text-subtle-foreground hover:text-muted-foreground data-[state=open]:text-muted-foreground"
                  >
                    <Icon name="more" size={15} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="right" align="start" sideOffset={8}>
                  <DropdownMenuItem
                    onSelect={() => {
                      void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
                      void qc.invalidateQueries({ queryKey: ['ops-agent-thread', activeThreadId] });
                    }}
                  >
                    <Icon name="refresh" className="size-4" />
                    刷新会话
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      setCollapsedGroups([]);
                      setThreadSearch('');
                      setSidebarSearchOpen(false);
                    }}
                  >
                    <Icon name="rows" className="size-4" />
                    展开全部
                  </DropdownMenuItem>
                  {isSuper && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem asChild>
                        <Link to="/settings/agent" className="flex items-center gap-2">
                          <Icon name="settings" className="size-4" />
                          模型与工具配置
                        </Link>
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            {sidebarSearchOpen && (
              <div className="w-full px-2 pb-0.5">
                <Input
                  autoFocus
                  value={threadSearch}
                  onChange={(e) => setThreadSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                      e.stopPropagation();
                      setThreadSearch('');
                      setSidebarSearchOpen(false);
                    }
                  }}
                  aria-label="搜索会话"
                  placeholder="搜索会话 / 设备..."
                  className="bg-background"
                />
              </div>
            )}
            {managementError && (
              <p role="alert" className="px-3 py-2 text-xs text-destructive-text">
                {managementError}
              </p>
            )}
            <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-2">
              {threadGroups.length === 0 ? (
                <div className="flex items-center gap-2 px-2 py-2">
                  <Icon
                    name={threadSearch.trim() ? 'search' : 'messageSquare'}
                    className="size-3.5 shrink-0 text-subtle-foreground/50"
                  />
                  <span className="text-xs leading-4 text-muted-foreground">
                    {threadSearch.trim() ? '未找到匹配的会话' : '暂无历史对话'}
                  </span>
                </div>
              ) : (
                threadGroups.map((group) => {
                  const collapsed = !threadSearch.trim() && collapsedGroups.includes(group.key);
                  return (
                    <div key={group.key} className="mb-2 flex flex-col gap-0.5">
                      <div className="group/devhead sticky top-0 z-10 flex min-h-9 items-center gap-1 bg-sidebar px-1 text-xs text-muted-foreground select-none">
                        <button
                          type="button"
                          aria-expanded={!collapsed}
                          title={group.label}
                          onClick={() =>
                            setCollapsedGroups((prev) =>
                              collapsed
                                ? prev.filter((id) => id !== group.key)
                                : [...prev, group.key],
                            )
                          }
                          className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1 text-left hover:bg-state-hover hover:text-foreground"
                        >
                          <Icon
                            name="chevronRight"
                            className={`size-3 shrink-0 transition-transform ${
                              !collapsed ? 'rotate-90' : ''
                            }`}
                          />
                          <OsIcon osName={group.osName} className="size-3.5" />
                          <span className="min-w-0 flex-1 truncate font-medium">{group.label}</span>
                          <span className="shrink-0 text-2xs tabular-nums text-subtle-foreground">
                            {group.threads.length}
                          </span>
                          <span
                            className={`size-1.5 shrink-0 rounded-full ${
                              group.online ? 'bg-success' : 'bg-muted-foreground/40'
                            }`}
                          />
                        </button>
                      </div>
                      {!collapsed && (
                        <div className="ml-3 flex flex-col gap-0.5 border-l border-border-seam pl-1">
                          {group.threads.map((thread) => {
                            const ids = thread.deviceIds?.length
                              ? thread.deviceIds
                              : thread.deviceId
                                ? [thread.deviceId]
                                : [];
                            const active = thread.id === activeThreadId;
                            const scope =
                              ids.length === 0
                                ? '全部设备'
                                : ids.length === 1
                                  ? `#${ids[0]}`
                                  : `${ids.length} 台设备`;
                            const running = (active && streaming) || thread.running;
                            return (
                              <div
                                key={thread.id}
                                title={`${scope} · ${thread.title || '新对话'}`}
                                className={`group/thread relative flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-sm text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground ${
                                  active ? 'bg-state-active font-medium' : ''
                                }`}
                                onClick={() => {
                                  setActiveThreadId(thread.id);
                                  setManagementError('');
                                  if (narrow) setSidebarOpen(false);
                                }}
                              >
                                {renamingId === thread.id ? (
                                  <ThreadRenameInput
                                    title={thread.title || '新对话'}
                                    label="重命名会话"
                                    onCommit={(title) => renameThread(thread.id, title)}
                                    onFinish={() => setRenamingId(null)}
                                  />
                                ) : (
                                  <button
                                    type="button"
                                    aria-pressed={active}
                                    className="h-full min-w-0 flex-1 truncate text-left font-inherit focus-visible:outline focus-visible:outline-ring"
                                  >
                                    {thread.title || '新对话'}
                                  </button>
                                )}
                                {thread.waiting ? (
                                  <span title="等待审批或回复" className="size-2 shrink-0 rounded-full bg-attention" />
                                ) : running && (
                                  <span
                                    className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-timeline-accent border-r-transparent"
                                    aria-label="执行中"
                                  />
                                )}
                                {renamingId !== thread.id && (
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <button
                                        type="button"
                                        aria-label="会话操作"
                                        className="flex size-7 shrink-0 items-center justify-center rounded-md text-subtle-foreground max-md:opacity-100 md:opacity-0 transition-opacity group-hover/thread:opacity-100 group-focus-within/thread:opacity-100 data-[state=open]:bg-state-active data-[state=open]:opacity-100 hover:bg-state-hover hover:text-muted-foreground"
                                        onClick={(e) => e.stopPropagation()}
                                        onPointerDown={(e) => e.stopPropagation()}
                                      >
                                        <Icon name="more" className="size-4" />
                                      </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent side="right" align="start" sideOffset={8}>
                                      <DropdownMenuItem
                                        onSelect={() => {
                                          setRenamingId(thread.id);
                                          setManagementError('');
                                        }}
                                      >
                                        <Icon name="edit" className="size-4" />
                                        重命名
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        variant="destructive"
                                        onSelect={() => {
                                          setManagementError('');
                                          setDeleteTarget({ id: thread.id, title: thread.title || '新对话' });
                                        }}
                                      >
                                        <Icon name="delete" className="size-4" />
                                        删除会话
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5 border-t border-border-seam p-2 text-xs text-muted-foreground select-none">
              <span
                className={`size-1.5 shrink-0 rounded-full ${
                  st.enabled ? 'bg-success' : 'bg-muted-foreground/40'
                }`}
              />
              <div className="relative min-w-0 flex-1" ref={pickerRef}>
                <button
                  type="button"
                  onClick={() => setDevicePickerOpen((v) => !v)}
                  className="flex min-w-0 w-full items-center gap-1 rounded px-1 py-1 text-left hover:bg-state-hover"
                >
                  <span className="min-w-0 flex-1 truncate" title={selectedDeviceLabel}>
                    {selectedDeviceLabel}
                  </span>
                  <Icon name="chevronDown" className="size-3 shrink-0" />
                </button>
                {devicePickerOpen && (
                  <div className="absolute bottom-full left-0 z-50 mb-2 w-72 max-w-[calc(100vw-72px)] rounded-xl border border-border bg-popover p-2.5 shadow-[var(--bb-shadow-overlay)]">
                    <div className="flex items-center justify-between gap-1.5 pb-2">
                      <span className="text-xs font-semibold text-foreground">选择目标设备范围</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void persistSelectedDevices([])}
                          className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                            selectedDeviceIds.length === 0
                              ? 'bg-primary text-primary-foreground'
                              : 'bg-surface-recessed text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          全部设备
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void persistSelectedDevices(
                              devices.filter((d) => d.online).map((d) => d.id),
                            )
                          }
                          className="rounded bg-surface-recessed px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                        >
                          仅选在线 ({onlineCount})
                        </button>
                      </div>
                    </div>
                    <Input
                      value={deviceSearch}
                      onChange={(e) => setDeviceSearch(e.target.value)}
                      placeholder="筛选设备名称 / IP / ID..."
                      className="mb-2"
                    />
                    <div className="max-h-64 space-y-1 overflow-y-auto pr-0.5">
                      {filteredDevices.length === 0 ? (
                        <div className="py-6 text-center text-xs text-muted-foreground">
                          暂无匹配设备
                        </div>
                      ) : (
                        filteredDevices.map((d) => {
                          const checked = selectedDeviceIds.includes(d.id);
                          return (
                            <label
                              key={d.id}
                              className={`flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                                checked ? 'bg-state-active' : 'hover:bg-state-hover'
                              }`}
                            >
                              <Checkbox
                                checked={checked}
                                onCheckedChange={() => toggleDeviceId(d.id)}
                              />
                              <OsIcon osName={d.osName} className="size-4 shrink-0" />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 truncate font-medium text-foreground">
                                  <span
                                    className={`inline-block size-1.5 shrink-0 rounded-full ${
                                      d.online ? 'bg-success' : 'bg-muted-foreground/40'
                                    }`}
                                  />
                                  <span className="truncate">
                                    #{d.id} {d.name}
                                  </span>
                                </div>
                                <div className="truncate text-[11px] text-muted-foreground">
                                  {d.ip || '未知 IP'} · {d.osName || '未知系统'}
                                </div>
                              </div>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </aside>
          <div
            role="separator"
            aria-orientation="vertical"
            title="拖拽调整侧栏宽度"
            onPointerDown={startSidebarResize}
            className="group relative z-10 w-0 shrink-0 cursor-col-resize max-md:hidden"
          >
            <span className="pointer-events-none absolute inset-y-0 left-0 z-10 w-px -translate-x-1/2 bg-transparent transition-colors group-hover:bg-sidebar-border" />
          </div>
        </>
      )}

      {/* 2. Center Chat Pane (powered by copied rdev conversation components) */}
      {!panelExpanded && (
        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          {/* Slim header: sidebar toggle + status + thread title | scope + actions */}
          <header className="flex h-12 shrink-0 items-center gap-x-2 border-b border-border-seam px-3 text-xs text-muted-foreground select-none">
            <Button
              kind="quiet"
              size="icon"
              aria-label={sidebarOpen ? '收起对话列表' : '展开对话列表'}
              aria-expanded={sidebarOpen}
              onClick={() => setSidebarOpen((v) => !v)}
              className="shrink-0"
            >
              <Icon name="panelLeft" size={15} />
            </Button>
            <span
              title={st.enabled ? '智能体服务可用' : '智能体服务不可用'}
              className={`size-2 shrink-0 rounded-full ${
                st.enabled ? 'bg-success' : 'bg-destructive'
              }`}
            />
            {streaming && <span className="shrink-0">{reconnecting ? "正在恢复连接" : "执行中"}</span>}
            <span
              title={activeThread?.title || '新对话'}
              className="min-w-0 flex-1 truncate text-sm text-foreground"
            >
              {activeThread?.title || '新对话'}
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    kind="quiet"
                    size="icon"
                    aria-label="会话操作"
                    className="shrink-0"
                  >
                    <Icon name="more" size={15} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    disabled={!activeThread}
                    onSelect={() => {
                      void qc.invalidateQueries({ queryKey: ['ops-agent-thread', activeThreadId] });
                    }}
                  >
                    <Icon name="refresh" className="size-4" />
                    刷新会话
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!activeThread || streaming || compacting}
                    onSelect={() => void handleCompact()}
                  >
                    <Icon name="sort" className="size-4" />
                    {compacting ? '正在压缩...' : '压缩上下文'}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!activeThread}
                    onSelect={() => {
                      if (!activeThread) return;
                      setRenameInput(activeThread.title || '新对话');
                      setRenameTarget({ id: activeThread.id, title: activeThread.title || '新对话' });
                    }}
                  >
                    <Icon name="edit" className="size-4" />
                    重命名
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={!activeThread}
                    onSelect={() => {
                      if (!activeThread) return;
                      setManagementError('');
                      setDeleteTarget({ id: activeThread.id, title: activeThread.title || '新对话' });
                    }}
                  >
                    <Icon name="delete" className="size-4" />
                    删除会话
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                kind="quiet"
                size="icon"
                aria-label="切换右侧面板"
                aria-pressed={rightTab !== null}
                title={rightTab ? '隐藏右侧面板' : '显示右侧面板'}
                onClick={() => setRightTab((prev) => (prev ? null : 'files'))}
                className="shrink-0"
              >
                <Icon name="panelRight" size={15} />
              </Button>
            </div>
          </header>

          {/* Transcript */}
          <div
            ref={transcriptRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              setScrollAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 96);
            }}
            className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <div className="mx-auto flex w-full max-w-[760px] min-w-0 flex-col gap-1 px-4 pt-3 pb-3">
              {transcript.length === 0 && !liveUserMsg && !liveTurn && (
                <div className="mx-auto w-full max-w-lg px-2 py-12 text-center">
                  <h2 className="text-xl font-semibold tracking-tight text-foreground">今天需要处理什么？</h2>
                  <p className="mt-2 text-sm text-muted-foreground">选择目标设备后，描述希望智能体协助完成的任务。</p>
                  <div className="mt-6 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {['检查设备运行状态', '分析近期异常日志', '查看硬件与系统信息', '检查磁盘空间使用情况'].map((prompt) => (
                      <button key={prompt} type="button"
                        className="rounded-lg border border-border-seam bg-card px-3 py-3 text-left text-sm hover:bg-state-hover"
                        onClick={() => {
                          setInput(prompt);
                          composerRef.current?.focus();
                        }}>
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {transcript.map((entry) =>
                entry.kind === 'user' ? (
                  <div
                    key={`u-${entry.id}`}
                    className="group/message ml-auto flex w-fit max-w-[70%] flex-col items-end"
                  >
                    <div className="max-w-full rounded-xl border border-border-seam bg-surface-recessed px-4 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground">
                      {entry.text}
                    </div>
                    <MessageActionBar
                      align="end"
                      text={entry.text}
                      timestamp={entry.createdAt ? new Date(entry.createdAt).getTime() : undefined}
                      copied={copiedUserId === entry.id}
                      onCopy={(txt) => {
                        void copyText(txt).then(() => {
                          setCopiedUserId(entry.id);
                          window.setTimeout(() => setCopiedUserId(null), 1500);
                        });
                      }}
                      onAddToChat={handleAddToChat}
                      t={agentT}
                    />
                  </div>
                ) : (
                  <div key={`t-${entry.turn.key}`} className="group/message">
                    <TurnView
                      turn={entry.turn}
                      t={agentT}
                      dimmed={entry.turn.key !== lastTurnKey && !streaming}
                      onAddToChat={handleAddToChat}
                    />
                  </div>
                ),
              )}

              {liveUserMsg && (
                <div className="group/message ml-auto flex w-fit max-w-[70%] flex-col items-end">
                  <div className="max-w-full rounded-xl border border-border-seam bg-surface-recessed px-4 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground">
                    {liveUserMsg}
                  </div>
                </div>
              )}

              {liveTurn && (
                <div className="group/message">
                  <TurnView
                    turn={liveTurn}
                    t={agentT}
                    active
                    onAddToChat={handleAddToChat}
                  />
                </div>
              )}
              {streaming && approvals.length === 0 && asks.length === 0 && !liveTurn?.tools.some((tool) => !tool.done) && (
                <div className="text-xs text-muted-foreground" role="status">
                  {reconnecting ? '正在恢复执行连接' : '正在执行'}
                </div>
              )}

              {approvals.map((item) => (
                <ApprovalCard
                  key={item.id}
                  item={item}
                  t={agentT}
                  onDecide={(decision) => {
                    if (!activeThreadId || !token) return;
                    setApprovals((prev) => prev.filter((a) => a.id !== item.id));
                    void approveAgentTool(token, activeThreadId, item.id, decision).catch(
                      (err) => {
                        setApprovals((prev) =>
                          prev.some((a) => a.id === item.id) ? prev : [...prev, item],
                        );
                        appToast.error(err instanceof Error ? err.message : '审批提交失败');
                      },
                    );
                  }}
                />
              ))}
              {asks.map((item) => (
                <AskCard
                  key={item.id}
                  item={item}
                  t={agentT}
                  onAnswer={(answer) => {
                    if (!activeThreadId || !token) return;
                    setAsks((prev) => prev.filter((a) => a.id !== item.id));
                    void answerAgentAsk(token, activeThreadId, item.id, answer).catch(
                      (err) => {
                        setAsks((prev) =>
                          prev.some((a) => a.id === item.id) ? prev : [...prev, item],
                        );
                        appToast.error(err instanceof Error ? err.message : '提交回答失败');
                      },
                    );
                  }}
                />
              ))}

              <div ref={scrollEndRef} />
            </div>
          </div>

          <ScrollToBottomButton
            visible={!scrollAtBottom}
            active={streaming}
            label="滚动到底部"
            onClick={() => {
              setScrollAtBottom(true);
              const el = transcriptRef.current;
              if (el) el.scrollTop = el.scrollHeight;
            }}
          />

          {/* Composer */}
          <footer className="shrink-0 px-3 pb-2 sm:px-4">
            <div className="mx-auto w-full max-w-[760px]">
              {todos.length > 0 && <TodoCard todos={todos} t={agentT} />}
              <div className="relative w-full rounded-2xl border border-border bg-background shadow-[var(--shadow-lift)]">
                {slashOpen && (
                  <div
                    id="agent-slash-list"
                    role="listbox"
                    aria-label="斜杠命令"
                    className="absolute inset-x-2 bottom-full z-20 mb-1 max-h-[min(20rem,45dvh)] overflow-y-auto rounded-lg border border-border bg-surface-raised-solid shadow-[var(--shadow-lift)]"
                  >
                    <div className="px-2.5 pt-1.5 pb-1 text-2xs tracking-wide text-muted-foreground uppercase">
                      斜杠命令
                    </div>
                    {slashFiltered.map((command, i) => {
                      const selectedIndex = Math.min(slashIndex, slashFiltered.length - 1);
                      return (
                        <button
                          key={command.name}
                          type="button"
                          id={`agent-slash-list-${command.name}`}
                          role="option"
                          aria-selected={i === selectedIndex}
                          tabIndex={-1}
                          onMouseDown={(e) => e.preventDefault()}
                          onMouseEnter={() => setSlashIndex(i)}
                          onClick={() => acceptSlash(command)}
                          className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-sm transition-colors ${
                            i === selectedIndex
                              ? 'bg-state-active text-foreground'
                              : 'text-muted-foreground hover:bg-state-hover'
                          }`}
                        >
                          <Icon name={command.icon} className="size-3.5 shrink-0" />
                          <span className="shrink-0 font-medium text-foreground">
                            /{command.name}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-xs">
                            {command.label} · {command.desc}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {composerError && (
                  <p role="alert" className="px-4 pt-2 text-xs text-destructive-text">
                    {composerError}
                  </p>
                )}

                {images.length > 0 && (
                  <div className="flex flex-wrap gap-2 px-3 pt-2.5">
                    {images.map((img, i) => (
                      <span key={`${img.name}-${i}`} className="relative shrink-0">
                        {img.previewUrl && (
                          <img
                            src={img.previewUrl}
                            alt={img.name}
                            className="h-16 w-24 rounded-md border border-border-seam object-cover"
                          />
                        )}
                        <button
                          type="button"
                          aria-label={`移除图片 ${img.name}`}
                          title={`移除图片 ${img.name}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setImages((prev) => prev.filter((_, idx) => idx !== i));
                            composerRef.current?.focus({ preventScroll: true });
                          }}
                          className="absolute -right-1 -top-1 z-10 inline-flex size-4 items-center justify-center rounded-full bg-black/55 text-white transition-colors hover:bg-black/70"
                        >
                          <Icon name="close" className="size-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {streaming && (
                  <div role="status" className="px-4 pt-2 text-xs text-muted-foreground">
                    智能体执行中，可直接输入内容并回车发送实时引导
                  </div>
                )}

                <Textarea
                  ref={composerRef}
                  rows={1}
                  value={input}
                  role="combobox"
                  aria-label="给智能体发消息"
                  aria-autocomplete="list"
                  aria-expanded={slashOpen}
                  aria-controls={slashOpen ? 'agent-slash-list' : undefined}
                  aria-activedescendant={
                    slashOpen
                      ? `agent-slash-list-${
                          slashFiltered[Math.min(slashIndex, slashFiltered.length - 1)]?.name
                        }`
                      : undefined
                  }
                  placeholder={
                    streaming
                      ? '输入引导内容，或输入 /stop 停止...'
                      : '给 Agent 发消息...（Enter 发送，Shift+Enter 换行）'
                  }
                  className="max-h-[max(68px,calc(50dvh-3rem))] min-h-[68px] w-full resize-none border-0 bg-transparent px-4 pt-3 pb-1 pr-14 text-sm leading-relaxed shadow-none placeholder:font-light placeholder:text-subtle-foreground/70 focus-visible:ring-0"
                  onChange={(e) => setInput(e.target.value)}
                  onPaste={(e) => {
                    if (e.clipboardData?.files?.length) {
                      e.preventDefault();
                      void attachImageFiles(e.clipboardData.files);
                    }
                  }}
                  onKeyDown={(e) => {
                    const composing = e.nativeEvent.isComposing || e.keyCode === 229;
                    if (slashOpen && !composing) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setSlashIndex((i) => (i + 1) % slashFiltered.length);
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setSlashIndex(
                          (i) => (i - 1 + slashFiltered.length) % slashFiltered.length,
                        );
                        return;
                      }
                      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
                        e.preventDefault();
                        acceptSlash(slashFiltered[Math.min(slashIndex, slashFiltered.length - 1)]);
                        return;
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setSlashDismissed(true);
                        return;
                      }
                    }
                    if (e.key === 'Enter' && !e.shiftKey && !composing) {
                      e.preventDefault();
                      void handleSend();
                    }
                  }}
                />

                <div className="relative flex shrink-0 select-none flex-row flex-wrap items-center gap-3 pb-2 pl-3.5 pr-[13px] pt-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files) void attachImageFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  <div className="flex min-w-9 flex-1 items-center gap-1">
                    <span className="flex h-8 min-w-0 items-center gap-1 px-1 text-xs text-muted-foreground">
                      <Icon name="cpu" className="size-3.5 shrink-0" />
                      <span className="truncate">{st.model || '未配置模型'}</span>
                    </span>
                    <Select value={reasoningOverride} onValueChange={setReasoningOverride}>
                      <SelectTrigger
                        aria-label="推理强度"
                        className="h-8 w-fit min-w-0 items-center justify-start gap-1 border-none bg-transparent px-1 text-xs text-muted-foreground shadow-none"
                      >
                        <Icon name="brain" className="size-3.5 shrink-0" />
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="default">默认</SelectItem>
                        <SelectItem value="off">关闭</SelectItem>
                        <SelectItem value="low">低</SelectItem>
                        <SelectItem value="medium">中</SelectItem>
                        <SelectItem value="high">高</SelectItem>
                      </SelectContent>
                    </Select>
                    <button
                      type="button"
                      title="添加图片"
                      aria-label="添加图片"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex size-8 shrink-0 items-center justify-center rounded-md text-subtle-foreground/75 transition-colors hover:bg-state-hover hover:text-muted-foreground"
                    >
                      <Icon name="paperclip" className="size-4" />
                    </button>
                  </div>

                  <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
                    {streaming && input.trim() && (
                      <Button
                        kind="quiet"
                        size="icon"
                        aria-label="发送引导"
                        title="发送引导 · Ctrl / ⌘ Enter"
                        onClick={() => void handleSend()}
                      >
                        <Icon name="zap" size={15} />
                      </Button>
                    )}
                    {streaming ? (
                      <Button
                        kind="secondary"
                        size="icon"
                        aria-label="停止"
                        title="停止 · Esc"
                        onClick={handleStop}
                      >
                        <Icon name="square" size={13} />
                      </Button>
                    ) : (
                      <Button
                        kind="primary"
                        size="icon"
                        aria-label="发送"
                        title="发送 · Enter"
                        onClick={() => void handleSend()}
                        disabled={!input.trim() && images.length === 0}
                      >
                        <Icon name="cornerDownLeft" size={15} />
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              {/* rdev footer strip: device + connection | permissions + context */}
              <div className="mt-1 flex min-h-6 max-h-6 select-none items-center justify-between gap-2 overflow-hidden pl-[15px] pr-3.5 max-md:mt-0 max-md:min-h-11 max-md:max-h-11">
                <button type="button" aria-label="选择目标设备" title={selectedDeviceLabel}
                  onClick={() => { setSidebarOpen(true); setDevicePickerOpen(true); }}
                  className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden rounded text-xs text-muted-foreground hover:text-foreground">
                  {effectivePanelDeviceId ? (
                    <OsIcon
                      osName={devices.find((d) => d.id === effectivePanelDeviceId)?.osName}
                      className="size-4 shrink-0"
                    />
                  ) : (
                    <Icon name="device" className="size-4 shrink-0" />
                  )}
                  <span className="min-w-0 truncate">{selectedDeviceLabel}</span>
                  <span
                    className={`size-1.5 shrink-0 rounded-full ${
                      st.enabled ? 'bg-success' : 'bg-destructive'
                    }`}
                  />
                </button>
                <span className="flex shrink-0 items-center gap-2">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label="下次执行权限模式"
                        title="新执行轮次的工具审批策略"
                        className={`flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 text-xs transition-colors ${
                          permMode === 'auto'
                            ? 'text-warning-text hover:text-warning-text data-[state=open]:text-warning-text'
                            : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        <Icon
                          name={PERM_MODES.find((p) => p.mode === permMode)?.icon ?? 'shield'}
                          className="size-3.5"
                        />
                        {PERM_MODES.find((p) => p.mode === permMode)?.label ?? '写操作需批准'}
                        <Icon name="chevronDown" className="size-3.5 text-subtle-foreground/75" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {PERM_MODES.map((p, i) => (
                        <Fragment key={p.mode}>
                          {i > 0 && <DropdownMenuSeparator />}
                          <DropdownMenuItem onSelect={() => setPermMode(p.mode)}>
                            <span
                              className={`flex min-w-0 flex-1 items-start gap-2 ${
                                p.mode === 'auto' ? 'text-warning-text' : ''
                              }`}
                            >
                              <Icon name={p.icon} className="size-4 shrink-0" />
                              <span className="min-w-0 flex-1">
                                <span className="block">{p.label}</span>
                                <span className="block text-2xs text-muted-foreground">{p.hint}</span>
                              </span>
                            </span>
                            {permMode === p.mode && (
                              <Icon name="check" className="size-4 shrink-0" />
                            )}
                          </DropdownMenuItem>
                        </Fragment>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {activeThread &&
                    (activeThread.inputTokens > 0 || activeThread.outputTokens > 0) && (
                      <button
                        type="button"
                        disabled={compacting || streaming}
                        onClick={() => void handleCompact()}
                        title="点击压缩当前会话上下文"
                        className="cursor-pointer disabled:opacity-50"
                      >
                        <ContextWindowIndicator
                          used={activeThread.inputTokens + activeThread.outputTokens}
                          t={agentT}
                        />
                      </button>
                    )}
                </span>
              </div>
            </div>
          </footer>
        </section>
      )}

      {/* Draggable Split Resize Handle */}
      {rightTab && !panelExpanded && (
        <div
          role="separator"
          aria-orientation="vertical"
          title="拖拽调整右侧面板宽度"
          onPointerDown={startPanelResize}
          className="group relative z-10 w-0 shrink-0 cursor-col-resize"
        >
          <span className="absolute inset-y-0 -left-2 w-4 cursor-col-resize touch-none" />
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-0 z-10 w-px bg-border-seam transition-colors group-hover:bg-border"
          />
        </div>
      )}

      {/* 3. Right Dockable Device Workspace Panel (rdev AgentRightPanel layout) */}
      {rightTab && (
        <aside
          style={panelExpanded ? undefined : { width: `${panelWidthPct}%` }}
          className={
            panelExpanded
              ? 'flex min-h-0 min-w-0 flex-1 flex-col bg-sidebar'
              : 'flex min-h-0 min-w-[360px] max-w-[75%] shrink-0 flex-col bg-sidebar'
          }
        >
          <div className="flex min-h-9 shrink-0 items-center justify-between gap-2 bg-sidebar px-4 py-0.5 select-none">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
              {(
                [
                  { id: 'files', label: '文件', icon: 'folder' },
                  { id: 'terminal', label: '终端', icon: 'terminal' },
                  { id: 'desktop', label: '桌面', icon: 'monitor' },
                  { id: 'telemetry', label: '监控', icon: 'activity' },
                ] as const
              ).map((item) => {
                const active = rightTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setRightTab(item.id)}
                    className={`inline-flex h-7 max-w-[196px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs transition-colors ${
                      active
                        ? 'bg-state-active text-foreground'
                        : 'text-muted-foreground hover:bg-state-hover hover:text-foreground'
                    }`}
                  >
                    <Icon name={item.icon} className="size-3.5 shrink-0" />
                    {item.label}
                  </button>
                );
              })}
            </div>
            <div className="flex min-w-0 shrink-0 items-center gap-1">
              <div className="w-32">
                <Select
                  value={String(effectivePanelDeviceId)}
                  onValueChange={(v) => setPanelDeviceId(Number(v) || 0)}
                >
                  <SelectTrigger className="h-7 text-xs">
                    <SelectValue placeholder="选择设备" />
                  </SelectTrigger>
                  <SelectContent>
                    {devices.map((d) => (
                      <SelectItem key={d.id} value={String(d.id)}>
                        #{d.id} {d.name} {d.online ? '(在线)' : '(离线)'}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                kind="quiet"
                size="icon"
                onClick={() => setPanelFull((v) => !v)}
                className="max-md:hidden"
                title={panelFull ? '退出全屏' : '最大化右侧面板'}
                aria-label={panelFull ? '退出全屏' : '最大化右侧面板'}
                aria-pressed={panelFull}
              >
                <span className="text-sm leading-none">{panelFull ? '⤡' : '⤢'}</span>
              </Button>
              <Button
                kind="quiet"
                size="icon"
                onClick={() => {
                  setPanelFull(false);
                  setRightTab(null);
                }}
                title="关闭右侧面板"
                aria-label="关闭右侧面板"
              >
                <Icon name="close" size={14} />
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
            {!effectivePanelDeviceId ? (
              <Feedback title="暂无可用设备">请先接入至少一台设备。</Feedback>
            ) : panelDeviceDetailQuery.isPending ? (
              <PanelLoadingSkeleton variant={rightTab} compact label="正在加载设备工作区…" />
            ) : panelDeviceDetailQuery.data ? (
              <Suspense
                fallback={<PanelLoadingSkeleton variant={rightTab} compact label="正在加载模块…" />}
              >
                {rightTab === 'desktop' ? (
                  <DesktopWorkspace
                    device={panelDeviceDetailQuery.data}
                    online={Boolean(panelDeviceRow?.online)}
                    immersive={false}
                    onToggleImmersive={() => {}}
                  />
                ) : rightTab === 'terminal' ? (
                  <TerminalWorkspace
                    device={panelDeviceDetailQuery.data}
                    online={Boolean(panelDeviceRow?.online)}
                    devices={devices}
                  />
                ) : rightTab === 'files' ? (
                  <FilesWorkspace
                    device={panelDeviceDetailQuery.data}
                    online={Boolean(panelDeviceRow?.online)}
                  />
                ) : (
                  <DeviceTelemetryMonitor
                    device={panelDeviceDetailQuery.data}
                    online={Boolean(panelDeviceRow?.online)}
                    onRefresh={() => void panelDeviceDetailQuery.refetch()}
                    refreshing={panelDeviceDetailQuery.isFetching}
                  />
                )}
              </Suspense>
            ) : (
              <Feedback title="无法加载设备详情">请确认对该设备拥有访问权限。</Feedback>
            )}
          </div>
          {panelDeviceRow && (
            <div className="flex h-8 shrink-0 items-center justify-between border-t border-border-seam bg-sidebar/80 px-3.5 text-2xs text-muted-foreground">
              <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                <span
                  aria-hidden="true"
                  className={`size-1.5 shrink-0 rounded-full ${
                    panelDeviceRow.online ? 'bg-success' : 'bg-muted-foreground/40'
                  }`}
                />
                <span className="truncate font-medium text-foreground/90">
                  {panelDeviceRow.name}
                </span>
                {panelDeviceRow.ip && (
                  <span className="font-mono text-subtle-foreground tabular-nums">
                    · {panelDeviceRow.ip}
                  </span>
                )}
              </span>
              <span className="shrink-0 font-mono text-subtle-foreground">
                {rightTab === 'desktop'
                  ? '实时桌面'
                  : rightTab === 'terminal'
                    ? '远程终端'
                    : rightTab === 'files'
                      ? '文件浏览'
                      : '实时遥测'}
              </span>
            </div>
          )}
        </aside>
      )}

      {/* Rename thread dialog (no native prompt) */}
      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名会话</DialogTitle>
            <DialogDescription>修改当前会话在侧栏和标题栏显示的名称。</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submitRenameDialog();
            }}
          >
            <Input
              autoFocus
              value={renameInput}
              maxLength={80}
              onChange={(event) => setRenameInput(event.target.value)}
              placeholder="会话名称"
            />
            <DialogFooter className="mt-4">
              <Button kind="secondary" onClick={() => setRenameTarget(null)}>
                取消
              </Button>
              <Button kind="primary" type="submit" disabled={!renameInput.trim()}>
                保存
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation dialog (no native confirm) */}
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleteMut.isPending) {
            setDeleteTarget(null);
            setManagementError('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除会话</DialogTitle>
            <DialogDescription>
              确定删除「{deleteTarget?.title || ''}」吗？删除后将无法恢复该会话的历史记录。
            </DialogDescription>
          </DialogHeader>
          {managementError && (
            <p role="alert" className="text-xs text-destructive-text">
              {managementError}
            </p>
          )}
          <DialogFooter className="mt-4">
            <Button
              kind="secondary"
              disabled={deleteMut.isPending}
              onClick={() => {
                setDeleteTarget(null);
                setManagementError('');
              }}
            >
              取消
            </Button>
            <Button
              kind="destructive"
              disabled={deleteMut.isPending}
              onClick={() => {
                if (!deleteTarget) return;
                setManagementError('');
                deleteMut.mutate(deleteTarget.id);
              }}
            >
              {deleteMut.isPending ? '正在删除...' : '删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
