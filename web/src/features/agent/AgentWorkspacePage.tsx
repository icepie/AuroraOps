import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import {
  answerAgentAsk,
  approveAgentTool,
  compactAgentThread,
  createAgentThread,
  forkAgentThread,
  deleteAgentThread,
  getAgentStatus,
  getAgentThread,
  promoteAgentQueueItem,
  removeAgentQueueItem,
  reorderAgentQueue,
  recoverAgentHistory,
  resetAgentThread,
  listAgentModels,
  listAgentSubagents,
  listAgentQueue,
  listAgentThreads,
  steerAgentThread,
  cancelAgentSubagent,
  pauseAgentThread,
  resumeAgentThread,
  steerAgentSubagent,
  stopAgentThread,
  streamAgentChat,
  streamAgentLive,
  updateAgentQueueItem,
  updateAgentThread,
  type AgentImageAttachment,
  type AgentMessage,
  type AgentPermMode,
  type AgentQueueItem,
  type AgentStreamEvent,
  type AgentToolCall,
  type AgentToolUIHint,
} from '../../api/agent';
import { getDevice, getDevices } from '../../api/operations';
import { overlayDeviceStatuses } from '../../lib/device-status/status-stream';
import { useDeviceStatus } from '../../state/use-device-status';
import { DeviceRail, useDeviceRailGroups } from '../../components/patterns/device-rail';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Icon,
  PendingRows,
  appToast,
} from '../../components/ui';
import { TooltipProvider } from '../../components/bb/tooltip';
import { useResizableSplit } from '../../components/patterns/workspace';
import {
  EMPTY_FILE_TABS,
  readFileTabs,
  writeFileTabs,
  type FileTabState,
} from './file-tabs-storage';
import {
  AgentChatPane,
  AgentRightPanel,
  AgentThreadSidebar,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  ThreadRenameDialog,
  dispatchSlashCommand,
  matchSlashCommand,
  useComposerAutosize,
  createStreamBatch,
  useComposerTextDraft,
  useComposerDraft,
  reorderPaths,
  applyTurnEvent,
  applyApprovalEvent,
  applyAskEvent,
  applySubagentEvent,
  mergeSubagentHistory,
  applyQueueEvent,
  applyTodosEvent,
  applyUserMessageEvent,
  createLiveTurn,
  shouldTogglePanel,
  invalidateAgentFilePreviewCache,
  applyUIHintEvent,
  createPanelLinkageState,
  exitDesktopObserveOnly,
  formatUIHintLabel,
  getAutoFollowStatus,
  isDesktopObserveActive,
  loadAutoFollowPreference,
  pauseAutoFollow,
  resetTurnLinkage,
  resumeAutoFollow,
  saveAutoFollowPreference,
  toggleAutoFollow,
  type PanelLinkageState,
  composerDraftKey,
  discardComposerTextDraft,
  setComposerTextDraft,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  needsAttachmentRaster,
  rasterizeAttachment,
  type AgentDisplayEntry,
  type AgentRightPanelTab,
  type PanelDock,
  type AgentSlashCommand,
  type ApprovalItem,
  type AskItem,
  type RenameTarget,
  type TodoItem,
  type TurnItem,
} from './rdev';
import './rdev/styles/agent-rdev.css';
import type { SubagentRun } from './rdev';

const HISTORY_PAGE = 80;
const EMPTY_IMAGES: AgentImageAttachment[] = [];

type RightPanelTab = AgentRightPanelTab | null;
type SlashCommand = AgentSlashCommand;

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
function buildTranscript(messages: AgentMessage[]): AgentDisplayEntry[] {
  const toolResultByCallId = new Map<string, AgentMessage>();
  for (const m of messages) {
    if (m.role === 'tool' && m.toolCallId) {
      toolResultByCallId.set(m.toolCallId, m);
    }
  }

  const out: AgentDisplayEntry[] = [];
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
      if (m.inputTokens || m.outputTokens) {
        currentTurn.usage = {
          inputTokens: m.inputTokens ?? 0,
          outputTokens: m.outputTokens ?? 0,
        };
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
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
  });

  const modelsQuery = useQuery({
    queryKey: ['ops-agent-models'],
    enabled: Boolean(token && statusQuery.data?.enabled),
    queryFn: ({ signal }) => listAgentModels(token, signal),
    staleTime: 5 * 60 * 1000,
    retry: false,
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
  const [searchParams, setSearchParams] = useSearchParams();
  const parsedThreadId = Number(searchParams.get('thread'));
  const activeThreadId = Number.isSafeInteger(parsedThreadId) && parsedThreadId > 0 ? parsedThreadId : null;
  const setActiveThreadId = useCallback((id: number | null, replace = false) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (id) next.set('thread', String(id));
      else next.delete('thread');
      next.delete('message');
      return next;
    }, { replace });
  }, [setSearchParams]);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; title: string } | null>(null);
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  const [managementError, setManagementError] = useState('');
  const [copiedUserId, setCopiedUserId] = useState<number | null>(null);

  // Multi-device scope state ([] = 全部设备)
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<number[]>([]);
  const [devicePickerOpen, setDevicePickerOpen] = useState(false);

  // Right dockable panel (rdev style: Desktop / Terminal / Files / Telemetry + drag resize + full width)
  const [rightTab, setRightTab] = useState<RightPanelTab>(null);
  const prevRightTabRef = useRef<RightPanelTab>(null);
  useEffect(() => {
    const wasOpen = prevRightTabRef.current !== null;
    const isOpen = rightTab !== null;
    prevRightTabRef.current = rightTab;
    // Give the chat + live device panel room on standard desktop widths (< 1600px)
    // by folding the Agent thread sidebar when the secondary panel opens.
    if (!wasOpen && isOpen && typeof window !== 'undefined' && window.innerWidth < 1600) {
      setSidebarOpen(false);
    }
  }, [rightTab]);
  const [fileTabState, setFileTabState] = useState<FileTabState>(EMPTY_FILE_TABS);
  const [panelDeviceId, setPanelDeviceId] = useState<number>(0);
  const [panelPickerOpen, setPanelPickerOpen] = useState(false);
  const { refresh: refreshDeviceGroups, ...deviceGroups } = useDeviceRailGroups(devicePickerOpen || panelPickerOpen);
  const refreshDevices = () => {
    void devicesQuery.refetch();
    refreshDeviceGroups();
  };
  const deviceListError = devicesQuery.error instanceof Error ? devicesQuery.error.message : null;
  const [panelFull, setPanelFull] = useState(false);
  const [panelDock, setPanelDockState] = useState<PanelDock>(() => {
    try {
      const saved = window.localStorage.getItem('auroraops.agent.panelDock.v1');
      if (saved === 'left' || saved === 'right' || saved === 'top' || saved === 'bottom') {
        return saved;
      }
    } catch {
      /* ignore */
    }
    return 'right';
  });
  const setPanelDock = useCallback((dock: PanelDock) => {
    setPanelDockState(dock);
    try {
      window.localStorage.setItem('auroraops.agent.panelDock.v1', dock);
    } catch {
      /* ignore */
    }
  }, []);
  const verticalPanelDock = panelDock === 'top' || panelDock === 'bottom';
  const panelBeforeChat = panelDock === 'left' || panelDock === 'top';
  const panelExpanded = panelFull || (narrow && rightTab !== null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { sizePct: panelWidthPct, startResize: startPanelResize } = useResizableSplit({
    containerRef,
    initialPct: 46,
    minPct: 28,
    maxPct: 72,
    dock: panelDock,
    storageKey: 'auroraops.agent.panelWidthPct',
  });

  const commitSidebarWidth = useCallback((nextWidth: number) => {
    setSidebarWidth(nextWidth);
    try {
      window.localStorage.setItem('auroraops.agent.sidebarWidth', String(Math.round(nextWidth)));
    } catch {
      /* ignore */
    }
  }, []);

  /* Mod+J toggles the right panel (skipped while typing). */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldTogglePanel(event)) return;
      event.preventDefault();
      setRightTab((prev) => {
        if (prev && streamingRef.current) {
          setLinkage((cur) => pauseAutoFollow(cur));
        }
        return prev ? null : 'files';
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Workspace panel linkage (Auto-Follow + CUA read-only observe mode + file refresh)
  const [linkage, setLinkage] = useState<PanelLinkageState>(() =>
    createPanelLinkageState(loadAutoFollowPreference()),
  );
  const linkageRef = useRef(linkage);
  linkageRef.current = linkage;
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;
  const streamingRef = useRef(false);
  const [fileRefreshVersions, setFileRefreshVersions] = useState<Record<string, number>>({});
  const hintTimerRef = useRef<number | null>(null);

  // Composer & live rdev TurnItem state
  const [input, setInput] = useComposerTextDraft(composerDraftKey(activeThreadId));
  const [reasoningOverride, setReasoningOverride] = useState<string>('default');
  const [permMode, setPermMode] = useState<AgentPermMode>('ask');
  const [images, setImages] = useComposerDraft<AgentImageAttachment[]>(
    String(activeThreadId ?? 'new'),
    EMPTY_IMAGES,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [streaming, setStreaming] = useState(false);
  streamingRef.current = streaming;
  const [paused, setPaused] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [scopeSaving, setScopeSaving] = useState(false);
  const scopeSavingRef = useRef(false);
  const creatingForSendRef = useRef(false);
  const [compacting, setCompacting] = useState(false);
  const [liveUserMsg, setLiveUserMsg] = useState<string | null>(null);
  const [liveTurn, setLiveTurn] = useState<TurnItem | null>(null);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [asks, setAsks] = useState<AskItem[]>([]);
  const [queue, setQueue] = useState<AgentQueueItem[]>([]);
  const [queueBusy, setQueueBusy] = useState(false);
  const [subagents, setSubagents] = useState<SubagentRun[]>([]);
  const [olderMessages, setOlderMessages] = useState<AgentMessage[]>([]);
  const [olderHasMore, setOlderHasMore] = useState<boolean | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const fileTabs = fileTabState.threadId === activeThreadId ? fileTabState.tabs : [];
  const rightFilePath = fileTabState.threadId === activeThreadId ? fileTabState.active : null;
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

  useComposerAutosize(composerRef, input);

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
    queryFn: ({ signal }) =>
      getAgentThread(token, activeThreadId!, signal, { limit: HISTORY_PAGE }),
  });

  const subagentHistoryQuery = useQuery({
    queryKey: ['ops-agent-subagents', activeThreadId],
    enabled: Boolean(token && statusQuery.data?.enabled && activeThreadId),
    queryFn: ({ signal }) => listAgentSubagents(token, activeThreadId!, signal),
  });
  const displayedSubagents = useMemo<SubagentRun[]>(
    () => mergeSubagentHistory(subagentHistoryQuery.data?.list ?? [], subagents),
    [subagentHistoryQuery.data, subagents],
  );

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
      setPaused(false);
      setLiveUserMsg(null);
      setLiveTurn(null);
      setTodos([]);
      setQueue([]);
      setSubagents([]);
      setApprovals([]);
      setAsks([]);
      setStreamError(null);
      setOlderMessages([]);
      setOlderHasMore(null);
      setHistoryLoading(false);
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current);
        hintTimerRef.current = null;
      }
      setLinkage((prev) => resetTurnLinkage(prev));
    }
    streamThreadRef.current = activeThreadId;
  }, [activeThreadId]);

  /* Right-panel file tabs follow the active thread; persist per thread. */
  useEffect(() => {
    const stored = readFileTabs(activeThreadId);
    setFileTabState((prev) => {
      const sameThread = prev.threadId === activeThreadId;
      const tabs = stored.tabs;
      const active =
        stored.active && tabs.includes(stored.active) ? stored.active : (tabs[0] ?? null);
      if (sameThread && prev.tabs.length === tabs.length && prev.active === active) return prev;
      return { threadId: activeThreadId, tabs, active };
    });
    setRightTab((cur) => (cur === 'file' && stored.tabs.length === 0 ? null : cur));
  }, [activeThreadId]);

  useEffect(() => {
    if (activeThreadId === null || fileTabState.threadId !== activeThreadId) return;
    writeFileTabs(activeThreadId, { tabs: fileTabState.tabs, active: fileTabState.active });
  }, [activeThreadId, fileTabState]);

  useEffect(() => {
    setComposerError('');
  }, [activeThreadId]);

  useEffect(() => () => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
      hintTimerRef.current = null;
    }
  }, []);

  const settleStream = useCallback(async (tid: number, controller: AbortController) => {
    const isCurrent = () => !controller.signal.aborted && abortRef.current === controller && streamThreadRef.current === tid;
    let delay = 1000;
    while (isCurrent()) {
      try {
        const detail = await getAgentThread(token, tid, controller.signal, { limit: HISTORY_PAGE });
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
        void qc.invalidateQueries({ queryKey: ['ops-agent-subagents', tid] });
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
    setQueue([]);
    setSubagents([]);
    void listAgentQueue(token, tid, controller.signal)
      .then((res) => {
        if (abortRef.current === controller) setQueue(res.queue ?? []);
      })
      .catch(() => {
        /* the queue event replay will populate it */
      });
    setApprovals([]);
    setAsks([]);
    setLiveUserMsg(null);
    setLiveTurn(createLiveTurn(startTime, startTime));

    void (async () => {
      const batch = createStreamBatch((frame) => {
        if (abortRef.current === controller && !controller.signal.aborted) {
          applyAgentEventRef.current(frame as unknown as AgentStreamEvent);
        }
      });
      try {
        await streamAgentLive(token, tid, (ev) => {
          if (abortRef.current === controller && !controller.signal.aborted) {
            setReconnecting(false);
            batch.push(ev as unknown as Record<string, unknown>);
          }
        }, controller.signal);
      } catch {
        if (abortRef.current === controller && !controller.signal.aborted) setReconnecting(true);
      } finally {
        batch.flush();
        batch.dispose();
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

  const scopedDevices = useMemo(
    () => selectedDeviceIds.length ? devices.filter((device) => selectedDeviceIds.includes(device.id)) : devices,
    [devices, selectedDeviceIds],
  );
  const panelDeviceRow = scopedDevices.find((device) => device.id === panelDeviceId)
    ?? (selectedDeviceIds.length
      ? scopedDevices.find((device) => device.id === selectedDeviceIds[0])
      : scopedDevices.find((device) => device.online))
    ?? scopedDevices[0];
  const effectivePanelDeviceId = panelDeviceRow?.id ?? 0;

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
    mutationFn: (deviceIdsOverride?: number[]) =>
      createAgentThread(token, {
        title: '新对话',
        deviceIds: deviceIdsOverride ?? selectedDeviceIds,
      }),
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
      discardComposerTextDraft(composerDraftKey(id));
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

  const handleStop = () => {
    if (activeThreadId && token) {
      setPaused(false);
      void stopAgentThread(token, activeThreadId).catch((err) => {
        appToast.error(err instanceof Error ? err.message : '停止执行失败');
      });
    }
  };

  const handleTogglePause = () => {
    if (!activeThreadId || !token || !streaming) return;
    const action = paused ? resumeAgentThread : pauseAgentThread;
    void action(token, activeThreadId)
      .then((res) => {
        setPaused(Boolean(res.paused));
      })
      .catch((err) => {
        appToast.error(err instanceof Error ? err.message : paused ? '恢复执行失败' : '暂停执行失败');
      });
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
    setComposerError('');
    const controller = new AbortController();
    const next: AgentImageAttachment[] = [];
    for (const file of arr) {
      if (next.length >= MAX_IMAGES) break;
      if (file.size > MAX_IMAGE_BYTES) {
        setComposerError(`图片 ${file.name} 超过 ${MAX_IMAGE_BYTES / 1024 / 1024}MB 上限`);
        continue;
      }
      let dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      let mime = file.type || 'image/png';
      /* Providers/history only share PNG support: rasterize AVIF/SVG/ICO. */
      if (needsAttachmentRaster(mime)) {
        try {
          dataUrl = await rasterizeAttachment(dataUrl, controller.signal);
          mime = 'image/png';
        } catch {
          setComposerError(`图片 ${file.name} 转换失败`);
          continue;
        }
      }
      const comma = dataUrl.indexOf(',');
      if (comma > 0) {
        next.push({
          name: file.name || 'screenshot.png',
          mime,
          data: dataUrl.slice(comma + 1),
          previewUrl: dataUrl,
        });
      }
    }
    if (next.length > 0) {
      setImages((prev) => [...prev, ...next].slice(0, MAX_IMAGES));
    }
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
          createMut.mutate(undefined);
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

  const applyWorkspaceHint = useCallback(
    (hint: AgentToolUIHint) => {
      if (hint.deviceId) {
        setPanelDeviceId(hint.deviceId);
      }
      if (hint.panel === 'file' && hint.path) {
        setFileTabState((prev) => {
          const base =
            prev.threadId === activeThreadId
              ? prev
              : { threadId: activeThreadId, tabs: [], active: null };
          const tabs = base.tabs.includes(hint.path!) ? base.tabs : [...base.tabs, hint.path!];
          return { threadId: activeThreadId, tabs, active: hint.path! };
        });
        setRightTab('file');
        return;
      }
      if (hint.panel !== 'file') {
        setRightTab(hint.panel);
      }
    },
    [activeThreadId],
  );

  const scheduleWorkspaceHint = useCallback(
    (hint: AgentToolUIHint, immediate: boolean) => {
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current);
        hintTimerRef.current = null;
      }
      if (immediate) {
        applyWorkspaceHint(hint);
        return;
      }
      hintTimerRef.current = window.setTimeout(() => {
        hintTimerRef.current = null;
        applyWorkspaceHint(hint);
      }, 200);
    },
    [applyWorkspaceHint],
  );

  const markManualPanelInteraction = useCallback(() => {
    if (streamingRef.current) {
      setLinkage((prev) => pauseAutoFollow(prev));
    }
  }, []);

  const applyAgentEvent = useCallback((ev: AgentStreamEvent) => {
    const now = Date.now();
    setTodos((prev) => applyTodosEvent(prev, ev));
    setLiveUserMsg((prev) => applyUserMessageEvent(prev, ev));
    setApprovals((prev) => applyApprovalEvent(prev, ev, now));
    setAsks((prev) => applyAskEvent(prev, ev, now));
    setQueue((prev) => applyQueueEvent(prev, ev));
    setSubagents((prev) => applySubagentEvent(prev, ev));
    setLiveTurn((prev) => applyTurnEvent(prev, ev, now));

    const decision = applyUIHintEvent(linkageRef.current, ev, { narrow: narrowRef.current });
    if (decision.next !== linkageRef.current) {
      linkageRef.current = decision.next;
      setLinkage(decision.next);
    }
    if (decision.invalidateFile) {
      const { deviceId, path } = decision.invalidateFile;
      invalidateAgentFilePreviewCache(deviceId, path);
      const key = `${deviceId}:${path}`;
      setFileRefreshVersions((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
    }
    if (decision.applyHint) {
      scheduleWorkspaceHint(decision.applyHint, ev.type === 'approval_request');
    }

    if (ev.type === 'run_paused') {
      setPaused(true);
    } else if (ev.type === 'run_resumed' || ev.type === 'done' || ev.type === 'error') {
      setPaused(false);
    }
    if (ev.type === 'error') {
      appToast.error(ev.message || '智能体执行出错');
    }
  }, [scheduleWorkspaceHint]);
  applyAgentEventRef.current = applyAgentEvent;

  const queueAction = useCallback(
    async (run: (tid: number) => Promise<{ queue?: AgentQueueItem[] }>, failText: string) => {
      if (!token || !activeThreadId) return;
      setQueueBusy(true);
      try {
        const res = await run(activeThreadId);
        if (Array.isArray(res.queue)) setQueue(res.queue);
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : failText);
      } finally {
        setQueueBusy(false);
      }
    },
    [token, activeThreadId],
  );

  const handleQueueUpdate = (id: string, text: string) => {
    void queueAction((tid) => updateAgentQueueItem(token, tid, id, text), '更新排队消息失败');
  };
  const handleQueueRemove = (id: string) => {
    void queueAction((tid) => removeAgentQueueItem(token, tid, id), '移出队列失败');
  };
  const handleQueuePromote = (id: string) => {
    void queueAction((tid) => promoteAgentQueueItem(token, tid, id), '提升排队消息失败');
  };
  const handleQueueMove = (id: string, direction: -1 | 1) => {
    const index = queue.findIndex((item) => item.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= queue.length) return;
    const ids = queue.map((item) => item.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    void queueAction((tid) => reorderAgentQueue(token, tid, ids), '调整队列顺序失败');
  };

  const handleEditForkMessage = useCallback(
    async (messageId: string, text: string) => {
      if (!token || !activeThreadId) return;
      const id = Number(messageId);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      try {
        const created = await forkAgentThread(token, activeThreadId, id, 'before');
        void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
        setComposerTextDraft(composerDraftKey(created.id), text);
        setActiveThreadId(created.id);
        setComposerError('');
        window.setTimeout(() => composerRef.current?.focus(), 0);
        appToast.success('已创建编辑分支，可修改后重新发送');
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '创建编辑分支失败');
      }
    },
    [token, activeThreadId, qc, setActiveThreadId],
  );

  const handleForkMessage = useCallback(
    async (messageId: string) => {
      if (!token || !activeThreadId) return;
      const id = Number(messageId);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      try {
        const created = await forkAgentThread(token, activeThreadId, id);
        void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
        setActiveThreadId(created.id);
        appToast.success('已创建分支会话');
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '创建分支失败');
      }
    },
    [token, activeThreadId, qc, setActiveThreadId],
  );

  const openFileTab = useCallback(
    (path: string) => {
      setFileTabState((prev) => {
        const base =
          prev.threadId === activeThreadId
            ? prev
            : { threadId: activeThreadId, tabs: [], active: null };
        const tabs = base.tabs.includes(path) ? base.tabs : [...base.tabs, path];
        return { threadId: activeThreadId, tabs, active: path };
      });
      setRightTab('file');
    },
    [activeThreadId],
  );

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
    setStreamError(null);
    setLinkage((prev) => resetTurnLinkage(prev));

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

    // Mid-turn steering: send guidance (text and/or images) into the active
    // turn's queue instead of blocking.
    if (streaming && activeThreadId && (text || images.length > 0)) {
      const queuedImages = images.map(({ name, mime, data }) => ({ name, mime, data }));
      setInput('');
      setImages([]);
      try {
        const res = await steerAgentThread(
          token,
          activeThreadId,
          text,
          queuedImages.length > 0 ? queuedImages : undefined,
        );
        if (Array.isArray(res.queue)) setQueue(res.queue);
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
        discardComposerTextDraft(composerDraftKey(null));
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
    setQueue([]);
    setSubagents([]);
    setApprovals([]);
    setAsks([]);
    setLiveTurn(createLiveTurn(startTime, startTime));

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const batch = createStreamBatch((frame) => {
        if (abortRef.current === controller && !controller.signal.aborted) {
          applyAgentEventRef.current(frame as unknown as AgentStreamEvent);
        }
      });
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
            if (abortRef.current === controller && !controller.signal.aborted) {
              batch.push(ev as unknown as Record<string, unknown>);
            }
          },
          controller.signal,
        );
      } finally {
        batch.flush();
        batch.dispose();
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : '智能体请求失败';
        setStreamError(msg);
        appToast.error(msg);
      }
    } finally {
      await settleStream(tid, controller);
    }
  };

  const persistedMessages = threadDetailQuery.data?.messages ?? [];
  const displayedMessages = useMemo(() => {
    const seen = new Set<number>();
    const merged: AgentMessage[] = [];
    for (const m of [...olderMessages, ...persistedMessages]) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      merged.push(m);
    }
    return merged;
  }, [olderMessages, persistedMessages]);
  const transcript = useMemo(() => buildTranscript(displayedMessages), [displayedMessages]);
  const historyHasMore =
    (olderHasMore ?? Boolean(threadDetailQuery.data?.hasMore)) && displayedMessages.length > 0;
  const loadOlderHistory = useCallback(async () => {
    if (!token || !activeThreadId || historyLoading || !historyHasMore) return;
    const first = displayedMessages[0];
    if (!first) return;
    setHistoryLoading(true);
    try {
      const res = await getAgentThread(token, activeThreadId, undefined, {
        limit: HISTORY_PAGE,
        before: first.id,
      });
      setOlderMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        return [...res.messages.filter((m) => !seen.has(m.id)), ...prev];
      });
      setOlderHasMore(Boolean(res.hasMore));
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '加载历史消息失败');
    } finally {
      setHistoryLoading(false);
    }
  }, [token, activeThreadId, historyLoading, historyHasMore, displayedMessages]);
  const lastTurnKey = useMemo(() => {
    for (let i = transcript.length - 1; i >= 0; i--) {
      const entry = transcript[i];
      if (entry.kind === 'turn') return entry.turn.key;
    }
    return null;
  }, [transcript]);

  /* History search jump: scroll the matched message into view. */
  const messageParam = searchParams.get('message');
  useEffect(() => {
    if (!messageParam) return;
    const el = document.getElementById(`agent-msg-${messageParam}`);
    if (el) el.scrollIntoView({ block: 'center' });
  }, [messageParam, transcript]);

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
          <Link to="/settings/agent" className="inline-flex no-underline">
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
          <Link to="/settings/agent" className="inline-flex no-underline">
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

  const effectivePanelDevice = effectivePanelDeviceId
    ? (devices.find((d) => d.id === effectivePanelDeviceId) ?? null)
    : null;

  const followStatus = getAutoFollowStatus(linkage);
  const desktopObserveOnly = isDesktopObserveActive(linkage, effectivePanelDeviceId || null);
  const pendingHintDeviceName = linkage.pendingHint?.deviceId
    ? devices.find((d) => d.id === linkage.pendingHint?.deviceId)?.name
    : undefined;

  const handleToggleAutoFollow = () => {
    const res = toggleAutoFollow(linkageRef.current);
    linkageRef.current = res.next;
    setLinkage(res.next);
    saveAutoFollowPreference(res.next.followEnabled);
    if (res.applyHint) {
      scheduleWorkspaceHint(res.applyHint, true);
    }
  };

  const linkageBannerNode = linkage.pendingHint ? (
    <div
      data-agent-linkage-banner=""
      className="flex shrink-0 items-center justify-between gap-2 border-b border-border-seam bg-primary/10 px-3.5 py-1.5 text-xs text-foreground"
    >
      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
        <Icon name="eye" className="size-3.5 shrink-0 text-primary" />
        <span className="truncate">
          智能体正在操作 {formatUIHintLabel(linkage.pendingHint, pendingHintDeviceName)}
        </span>
      </span>
      <Button
        kind="secondary"
        className="h-6 shrink-0 px-2 text-2xs"
        onClick={() => {
          const res = resumeAutoFollow(linkageRef.current);
          linkageRef.current = res.next;
          setLinkage(res.next);
          saveAutoFollowPreference(true);
          if (res.applyHint) {
            scheduleWorkspaceHint(res.applyHint, true);
          }
        }}
      >
        立即查看
      </Button>
    </div>
  ) : null;

  const rightPanelNode = rightTab ? (
          <AgentRightPanel
            tab={rightTab}
            onTabChange={(nextTab) => {
              markManualPanelInteraction();
              setRightTab(nextTab);
            }}
            widthPct={panelWidthPct}
            dock={panelDock}
            onDockChange={setPanelDock}
            expanded={panelExpanded}
            fileTabs={fileTabs}
            filePath={rightFilePath}
            fileRefreshVersions={fileRefreshVersions}
            autoFollowStatus={followStatus}
            onToggleAutoFollow={handleToggleAutoFollow}
            desktopObserveOnly={desktopObserveOnly}
            desktopObserveReason={linkage.observeReason}
            onExitDesktopObserveOnly={() => {
              setLinkage((prev) => exitDesktopObserveOnly(prev));
            }}
            onSelectFile={(path) => {
              markManualPanelInteraction();
              setFileTabState((prev) =>
                prev.threadId === activeThreadId ? { ...prev, active: path } : prev,
              );
              setRightTab('file');
            }}
            onOpenPath={openFileTab}
            onReorderFiles={(from, to) => {
              setFileTabState((prev) =>
                prev.threadId === activeThreadId
                  ? { ...prev, tabs: reorderPaths(prev.tabs, from, to) }
                  : prev,
              );
            }}
            onAddToChat={handleAddToChat}
            onCloseFile={(path) => {
              const index = fileTabs.indexOf(path);
              const remaining = fileTabs.filter((p) => p !== path);
              setFileTabState((prev) => {
                if (prev.threadId !== activeThreadId) return prev;
                const nextActive =
                  prev.active === path
                    ? (remaining[Math.max(0, Math.min(index, remaining.length - 1))] ?? null)
                    : prev.active;
                return { ...prev, tabs: remaining, active: nextActive };
              });
              if (remaining.length === 0) {
                setRightTab((current) => (current === 'file' ? 'files' : current));
              }
            }}
            full={panelFull}
            onToggleFull={() => setPanelFull((v) => !v)}
            onClose={() => {
              markManualPanelInteraction();
              setPanelFull(false);
              setRightTab(null);
            }}
            onStartResize={startPanelResize}
            devices={devices}
            effectiveDeviceId={effectivePanelDeviceId || null}
            deviceRow={panelDeviceRow ?? null}
            deviceDetail={panelDeviceDetailQuery.data}
            deviceDetailLoading={panelDeviceDetailQuery.isPending}
            deviceDetailFetching={panelDeviceDetailQuery.isFetching}
            onRefreshDeviceDetail={() => {
              void panelDeviceDetailQuery.refetch();
            }}
            onOpenDevicePicker={() => setPanelPickerOpen(true)}
          />
  ) : null;

  return (
    <TooltipProvider delayDuration={350}>
      <div
        ref={containerRef}
        className="agent-workspace relative flex h-full min-h-0 w-full flex-1 overflow-hidden bg-background text-foreground"
      >
        {/* 1. Left Thread Sidebar (get-bb/bb + rdev ThreadSidebar) */}
        <AgentThreadSidebar
          open={sidebarOpen && !panelExpanded}
          narrow={narrow}
          width={sidebarWidth}
          onWidthChange={setSidebarWidth}
          onWidthCommit={commitSidebarWidth}
          onClose={() => setSidebarOpen(false)}
          threads={threads}
          activeThreadId={activeThreadId}
          streaming={streaming}
          creating={createMut.isPending}
          renamingId={renamingId}
          managementError={managementError}
          isSuper={isSuper}
          serviceEnabled={Boolean(st.enabled)}
          devices={devices}
          devicesLoading={devicesQuery.isPending}
          deviceListError={deviceListError}
          deviceGroups={deviceGroups}
          selectedDeviceIds={selectedDeviceIds}
          selectedDeviceLabel={selectedDeviceLabel}
          onlineCount={onlineCount}
          devicePickerOpen={devicePickerOpen}
          onDevicePickerOpenChange={setDevicePickerOpen}
          onToggleDeviceId={toggleDeviceId}
          onSelectDevices={(ids) => {
            void persistSelectedDevices(ids);
          }}
          onRefreshDevices={refreshDevices}
          onNewThread={() => createMut.mutate(undefined)}
          onNewThreadForDevice={(deviceId) => createMut.mutate([deviceId])}
          onSelectThread={(id) => {
            setActiveThreadId(id);
            setManagementError('');
          }}
          onRenameStart={(id) => {
            setRenamingId(id);
            setManagementError('');
          }}
          onRenameCommit={(id, title) => renameThread(id, title)}
          onRenameFinish={() => setRenamingId(null)}
          onDeleteRequest={(target) => {
            setManagementError('');
            setDeleteTarget(target);
          }}
          onRefreshThreads={() => {
            void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
            void qc.invalidateQueries({ queryKey: ['ops-agent-thread', activeThreadId] });
          }}
          onTogglePin={(threadId, pinned) => {
            if (!token) return;
            void updateAgentThread(token, threadId, { pinned })
              .then(() => {
                void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
              })
              .catch((err) => {
                appToast.error(err instanceof Error ? err.message : '置顶会话失败');
              });
          }}
        />

        {/* 2-3. Center chat + dockable panel */}
        <div
          className={`flex min-h-0 min-w-0 flex-1 ${
            verticalPanelDock && !panelExpanded ? 'flex-col' : 'flex-row'
          }`}
        >
          {panelBeforeChat && rightPanelNode}

        {!panelExpanded && (
          <AgentChatPane
            topBanner={linkageBannerNode}
            sidebarOpen={sidebarOpen}
            onToggleSidebar={() => setSidebarOpen((v) => !v)}
            rightPanelOpen={rightTab !== null}
            onToggleRightPanel={() => {
              setRightTab((prev) => {
                if (prev) markManualPanelInteraction();
                return prev ? null : 'files';
              });
            }}
            serviceEnabled={Boolean(st.enabled)}
            modelName={st.model || ''}
            models={modelsQuery.data?.models ?? []}
            onModelChange={(model) => {
              if (!activeThreadId || !token) return;
              void updateAgentThread(token, activeThreadId, { model })
                .then(() => {
                  void qc.invalidateQueries({ queryKey: ['ops-agent-thread', activeThreadId] });
                  void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
                })
                .catch((err) => {
                  appToast.error(err instanceof Error ? err.message : '切换模型失败');
                });
            }}
            activeThread={activeThread}
            streaming={streaming}
            paused={paused}
            reconnecting={reconnecting}
            compacting={compacting}
            transcript={transcript}
            lastTurnKey={lastTurnKey}
            liveUserMsg={liveUserMsg}
            liveTurn={liveTurn}
            approvals={approvals}
            asks={asks}
            todos={todos}
            hasMoreHistory={historyHasMore}
            loadingHistory={historyLoading}
            onLoadEarlier={() => {
              void loadOlderHistory();
            }}
            queue={queue}
            queueBusy={queueBusy}
            onUpdateQueued={handleQueueUpdate}
            onRemoveQueued={handleQueueRemove}
            onPromoteQueued={handleQueuePromote}
            onMoveQueued={handleQueueMove}
            copiedUserId={copiedUserId}
            onCopyUserMessage={(id) => {
              setCopiedUserId(id);
              window.setTimeout(() => setCopiedUserId(null), 1500);
            }}
            onAddToChat={handleAddToChat}
            onApprove={(id, decision) => {
              if (!activeThreadId || !token) return;
              const target = approvals.find((a) => a.id === id);
              setApprovals((prev) => prev.filter((a) => a.id !== id));
              void approveAgentTool(token, activeThreadId, id, decision).catch((err) => {
                if (target) {
                  setApprovals((prev) => (prev.some((a) => a.id === id) ? prev : [...prev, target]));
                }
                appToast.error(err instanceof Error ? err.message : '审批提交失败');
              });
            }}
            onAnswerAsk={(id, answer) => {
              if (!activeThreadId || !token) return;
              const target = asks.find((a) => a.id === id);
              setAsks((prev) => prev.filter((a) => a.id !== id));
              void answerAgentAsk(token, activeThreadId, id, answer).catch((err) => {
                if (target) {
                  setAsks((prev) => (prev.some((a) => a.id === id) ? prev : [...prev, target]));
                }
                appToast.error(err instanceof Error ? err.message : '提交回答失败');
              });
            }}
            transcriptRef={transcriptRef}
            scrollEndRef={scrollEndRef}
            scrollAtBottom={scrollAtBottom}
            onScrollAtBottomChange={setScrollAtBottom}
            composerRef={composerRef}
            fileInputRef={fileInputRef}
            input={input}
            onInputChange={setInput}
            composerError={composerError || null}
            images={images}
            onAttachFiles={(files) => {
              void attachImageFiles(files);
            }}
            onRemoveImage={(idx) => {
              setImages((prev) => prev.filter((_, i) => i !== idx));
            }}
            slashOpen={slashOpen}
            slashFiltered={slashFiltered}
            slashIndex={slashIndex}
            onSlashIndexChange={setSlashIndex}
            onSlashDismiss={() => setSlashDismissed(true)}
            onAcceptSlash={acceptSlash}
            reasoningOverride={reasoningOverride}
            onReasoningChange={setReasoningOverride}
            permMode={permMode}
            onPermModeChange={setPermMode}
            selectedDeviceLabel={selectedDeviceLabel}
            effectivePanelDevice={effectivePanelDevice}
            onOpenDevicePicker={() => {
              setSidebarOpen(true);
              setDevicePickerOpen(true);
            }}
            onSend={() => {
              void handleSend();
            }}
            onStop={handleStop}
            onTogglePause={handleTogglePause}
            onRefreshThread={() => {
              void qc.invalidateQueries({ queryKey: ['ops-agent-thread', activeThreadId] });
            }}
            onCompactThread={() => {
              void handleCompact();
            }}
            onRenameActiveThread={() => {
              if (!activeThread) return;
              setRenameTarget({ id: activeThread.id, title: activeThread.title || '新对话' });
            }}
            onDeleteActiveThread={() => {
              if (!activeThread) return;
              setManagementError('');
              setDeleteTarget({ id: activeThread.id, title: activeThread.title || '新对话' });
            }}
            connectionError={streamError}
            subagents={displayedSubagents}
            onCancelSubagent={(id) => {
              if (!token || !activeThreadId) return;
              void cancelAgentSubagent(token, activeThreadId, id).catch((err) => {
                appToast.error(err instanceof Error ? err.message : '取消子任务失败');
              });
            }}
            onSteerSubagent={(id, message) => {
              if (!token || !activeThreadId) return;
              void steerAgentSubagent(token, activeThreadId, id, message).catch((err) => {
                appToast.error(err instanceof Error ? err.message : '引导子任务失败');
              });
            }}
            onResetThread={() => {
              if (!token || !activeThreadId) return;
              if (
                !window.confirm(
                  '确定清空当前会话的上下文吗？消息记录将被删除，但会话本身保留。',
                )
              ) {
                return;
              }
              void resetAgentThread(token, activeThreadId)
                .then(() => {
                  setOlderMessages([]);
                  setOlderHasMore(null);
                  void qc.invalidateQueries({ queryKey: ['ops-agent-thread', activeThreadId] });
                  void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
                  appToast.success('已重置上下文');
                })
                .catch((err) => {
                  appToast.error(err instanceof Error ? err.message : '重置上下文失败');
                });
            }}
            onRecoverHistory={() => {
              if (!token || !activeThreadId) return;
              void recoverAgentHistory(token, activeThreadId)
                .then((res) => {
                  appToast.success(`已恢复 ${res.recovered} 条历史消息`);
                  void qc.invalidateQueries({ queryKey: ['ops-agent-thread', activeThreadId] });
                  setOlderMessages([]);
                  setOlderHasMore(null);
                })
                .catch((err) => {
                  appToast.error(err instanceof Error ? err.message : '恢复历史失败');
                });
            }}
            onOpenFile={openFileTab}
            onForkMessage={handleForkMessage}
            onEditForkMessage={handleEditForkMessage}
            onSelectHistoryHit={(threadId, messageId) => {
              const next = new URLSearchParams(searchParams);
              next.set('thread', String(threadId));
              next.set('message', messageId);
              setSearchParams(next);
            }}
          />
        )}

          {!panelBeforeChat && rightPanelNode}
        </div>

        {/* Panel Device Switcher Dialog */}
        <Dialog open={panelPickerOpen} onOpenChange={setPanelPickerOpen}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>切换面板设备</DialogTitle>
              <DialogDescription>可选设备来自当前会话的设备范围。</DialogDescription>
            </DialogHeader>
            <div className="h-[min(55vh,26rem)]">
              <DeviceRail
                devices={scopedDevices}
                selectedId={effectivePanelDeviceId ? String(effectivePanelDeviceId) : ''}
                allowDrag={false}
                onSelect={(id) => {
                  markManualPanelInteraction();
                  setPanelDeviceId(Number(id));
                  setPanelPickerOpen(false);
                }}
                loading={devicesQuery.isPending}
                error={deviceListError}
                onRefresh={refreshDevices}
                className="lg:w-full xl:w-full"
                {...deviceGroups}
              />
            </div>
          </DialogContent>
        </Dialog>

        {/* Rename Thread Dialog (get-bb/bb + rdev ThreadRenameDialog) */}
        <ThreadRenameDialog
          target={renameTarget}
          open={renameTarget !== null}
          onCommit={(id, title) => {
            renameThread(id, title);
          }}
          onClose={() => setRenameTarget(null)}
        />

        {/* Delete Confirmation Dialog */}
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
    </TooltipProvider>
  );
}
