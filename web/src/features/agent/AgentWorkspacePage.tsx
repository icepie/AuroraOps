import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  type AgentToolCall,
} from '../../api/agent';
import { getDevice, getDevices } from '../../api/operations';
import { overlayDeviceStatuses } from '../devices/status-stream';
import { useDeviceStatus } from '../devices/use-device-status';
import { DeviceRail } from '../devices/DeviceRail';
import { useDeviceRailGroups } from '../devices/use-device-rail-groups';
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
  type AgentDisplayEntry,
  type AgentRightPanelTab,
  type AgentSlashCommand,
  type ApprovalItem,
  type AskItem,
  type RenameTarget,
  type TodoItem,
  type ToolItem,
  type TurnItem,
} from './rdev';
import './rdev/styles/agent-rdev.css';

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
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  const [managementError, setManagementError] = useState('');
  const [copiedUserId, setCopiedUserId] = useState<number | null>(null);

  // Multi-device scope state ([] = 全部设备)
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<number[]>([]);
  const [devicePickerOpen, setDevicePickerOpen] = useState(false);

  // Right dockable panel (rdev style: Desktop / Terminal / Files / Telemetry + drag resize + full width)
  const [rightTab, setRightTab] = useState<RightPanelTab>(null);
  const [panelDeviceId, setPanelDeviceId] = useState<number>(0);
  const [panelPickerOpen, setPanelPickerOpen] = useState(false);
  const { refresh: refreshDeviceGroups, ...deviceGroups } = useDeviceRailGroups(devicePickerOpen || panelPickerOpen);
  const refreshDevices = () => {
    void devicesQuery.refetch();
    refreshDeviceGroups();
  };
  const deviceListError = devicesQuery.error instanceof Error ? devicesQuery.error.message : null;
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

  const commitSidebarWidth = useCallback((nextWidth: number) => {
    setSidebarWidth(nextWidth);
    try {
      window.localStorage.setItem('auroraops.agent.sidebarWidth', String(Math.round(nextWidth)));
    } catch {
      /* ignore */
    }
  }, []);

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

  const effectivePanelDevice = effectivePanelDeviceId
    ? (devices.find((d) => d.id === effectivePanelDeviceId) ?? null)
    : null;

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
          onNewThread={() => createMut.mutate()}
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
        />

        {/* 2. Center Chat Pane (get-bb/bb + rdev ChatPaneView) */}
        {!panelExpanded && (
          <AgentChatPane
            sidebarOpen={sidebarOpen}
            onToggleSidebar={() => setSidebarOpen((v) => !v)}
            rightPanelOpen={rightTab !== null}
            onToggleRightPanel={() => setRightTab((prev) => (prev ? null : 'files'))}
            serviceEnabled={Boolean(st.enabled)}
            modelName={st.model || ''}
            activeThread={activeThread}
            streaming={streaming}
            reconnecting={reconnecting}
            compacting={compacting}
            transcript={transcript}
            lastTurnKey={lastTurnKey}
            liveUserMsg={liveUserMsg}
            liveTurn={liveTurn}
            approvals={approvals}
            asks={asks}
            todos={todos}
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
          />
        )}

        {/* 3. Right Dockable Device Workspace Panel (get-bb/bb + rdev SecondaryPanel) */}
        {rightTab && (
          <AgentRightPanel
            tab={rightTab}
            onTabChange={setRightTab}
            widthPct={panelWidthPct}
            expanded={panelExpanded}
            full={panelFull}
            onToggleFull={() => setPanelFull((v) => !v)}
            onClose={() => {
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
        )}

        {/* Panel Device Switcher Dialog */}
        <Dialog open={panelPickerOpen} onOpenChange={setPanelPickerOpen}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>切换面板设备</DialogTitle>
              <DialogDescription>可选设备来自当前会话的设备范围。</DialogDescription>
            </DialogHeader>
            <div className="h-[min(55dvh,26rem)]">
              <DeviceRail
                devices={scopedDevices}
                selectedId={effectivePanelDeviceId ? String(effectivePanelDeviceId) : ''}
                allowDrag={false}
                onSelect={(id) => {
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
