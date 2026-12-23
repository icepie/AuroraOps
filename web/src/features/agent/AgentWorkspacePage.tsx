import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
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
import { OsIcon } from '../../components/bb/os-icon';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Checkbox,
  Feedback,
  Icon,
  Input,
  PendingRows,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  appToast,
} from '../../components/ui';
import { PageHeader, PageShell } from '../../components/patterns';
import {
  ApprovalCard,
  AskCard,
  ContextWindowIndicator,
  MessageActionBar,
  TodoCard,
  TurnView,
  agentT,
  copyText,
  dispatchSlashCommand,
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

const QUICK_PROMPTS = [
  { title: '全量设备巡检', text: '巡检所有在线设备的系统版本、IP 与运行状态，汇总输出 Markdown 表格' },
  { title: '性能与负载诊断', text: '检查已选设备的 CPU、内存与磁盘占用情况，指出异常项' },
  { title: '探索 CUA 桌面能力', text: '列出目标设备当前可用的 CUA 原生桌面自动化工具目录' },
  { title: '网络与运行时间', text: '查看目标设备主机名、网卡 IP 与系统运行时间' },
];

function parseToolCalls(raw?: string): AgentToolCall[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function formatTokens(n: number): string {
  if (!n) return '0';
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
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
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [threadSearch, setThreadSearch] = useState('');
  const [activeThreadId, setActiveThreadId] = useState<number | null>(null);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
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
  const [permMode, setPermMode] = useState<AgentPermMode>('auto');
  const [images, setImages] = useState<AgentImageAttachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [liveUserMsg, setLiveUserMsg] = useState<string | null>(null);
  const [liveTurn, setLiveTurn] = useState<TurnItem | null>(null);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [asks, setAsks] = useState<AskItem[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const threads = threadsQuery.data?.list ?? [];
  const filteredThreads = useMemo(() => {
    const kw = threadSearch.trim().toLowerCase();
    if (!kw) return threads;
    return threads.filter((t) => (t.title || '').toLowerCase().includes(kw));
  }, [threads, threadSearch]);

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
      setActiveThreadId(threads[0].id);
      const ids = threads[0].deviceIds?.length
        ? threads[0].deviceIds
        : threads[0].deviceId
          ? [threads[0].deviceId]
          : [];
      setSelectedDeviceIds(ids);
    }
  }, [activeThreadId, threads]);

  const threadDetailQuery = useQuery({
    queryKey: ['ops-agent-thread', activeThreadId],
    enabled: Boolean(token && statusQuery.data?.enabled && activeThreadId),
    queryFn: ({ signal }) => getAgentThread(token, activeThreadId!, signal),
  });

  useEffect(() => {
    const th = threadDetailQuery.data?.thread;
    if (!th) return;
    const ids = th.deviceIds?.length ? th.deviceIds : th.deviceId ? [th.deviceId] : [];
    setSelectedDeviceIds(ids);
  }, [threadDetailQuery.data?.thread]);

  const effectivePanelDeviceId = useMemo(() => {
    if (panelDeviceId && devices.some((d) => d.id === panelDeviceId)) return panelDeviceId;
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
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [threadDetailQuery.data?.messages?.length, liveTurn?.text, liveTurn?.reasoning, liveTurn?.tools.length]);

  const createMut = useMutation({
    mutationFn: () => createAgentThread(token, { title: '新对话', deviceIds: selectedDeviceIds }),
    onSuccess: (thread) => {
      void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
      setActiveThreadId(thread.id);
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '创建对话失败'),
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) => deleteAgentThread(token, id),
    onSuccess: (_, id) => {
      void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
      if (activeThreadId === id) {
        setActiveThreadId(null);
      }
      appToast.success('已删除对话');
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '删除对话失败'),
  });

  const persistSelectedDevices = async (nextIds: number[]) => {
    setSelectedDeviceIds(nextIds);
    if (nextIds.length > 0 && !nextIds.includes(panelDeviceId)) {
      setPanelDeviceId(nextIds[0]);
    }
    if (activeThreadId) {
      try {
        await updateAgentThread(token, activeThreadId, { deviceIds: nextIds });
        void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
      } catch {
        /* ignore */
      }
    }
  };

  const toggleDeviceId = (id: number) => {
    const exists = selectedDeviceIds.includes(id);
    const next = exists ? selectedDeviceIds.filter((x) => x !== id) : [...selectedDeviceIds, id];
    void persistSelectedDevices(next);
  };

  const handleRenameSubmit = async (id: number) => {
    const title = renameDraft.trim();
    setRenamingId(null);
    if (!title) return;
    try {
      await updateAgentThread(token, id, { title });
      void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
      void qc.invalidateQueries({ queryKey: ['ops-agent-thread', id] });
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '重命名失败');
    }
  };

  const handleStop = () => {
    if (activeThreadId && token) {
      void stopAgentThread(token, activeThreadId).catch(() => {});
    }
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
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

  const slashCommands = useMemo<ExecutableSlashCommand[]>(
    () => [
      {
        name: 'new',
        aliases: ['reset'],
        run: () => {
          createMut.mutate();
          return true;
        },
      },
      {
        name: 'compact',
        allowArgs: true,
        run: (arg) => {
          void handleCompact(arg);
          return true;
        },
      },
      {
        name: 'stop',
        runningOnly: true,
        run: () => {
          handleStop();
          return true;
        },
      },
      {
        name: 'all',
        run: () => {
          void persistSelectedDevices([]);
          appToast.success('已切换为「全部设备」模式');
          return true;
        },
      },
      {
        name: 'online',
        run: () => {
          const onlineIds = devices.filter((d) => d.online).map((d) => d.id);
          void persistSelectedDevices(onlineIds);
          appToast.success(`已选中全部 ${onlineIds.length} 台在线设备`);
          return true;
        },
      },
    ],
    [createMut, devices, activeThreadId, compacting, streaming],
  );

  const handleAddToChat = (quoted: string) => {
    const snippet = quoted
      .split('\n')
      .slice(0, 6)
      .map((line) => `> ${line}`)
      .join('\n');
    setInput((prev) => (prev ? `${prev}\n${snippet}\n` : `${snippet}\n`));
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if ((!text && images.length === 0) || !token) return;

    if (
      !overrideText &&
      dispatchSlashCommand(text, slashCommands, streaming, () => setInput(''))
    ) {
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
      try {
        const created = await createAgentThread(token, { title: '新对话', deviceIds: selectedDeviceIds });
        tid = created.id;
        setActiveThreadId(created.id);
        void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : '创建会话失败');
        return;
      }
    }

    const attachedImages = images.map(({ name, mime, data }) => ({ name, mime, data }));
    const startTime = Date.now();
    setInput('');
    setImages([]);
    setStreaming(true);
    setLiveUserMsg(text || `[图片 × ${attachedImages.length}]`);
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
        (ev: AgentStreamEvent) => {
          const now = Date.now();
          if (ev.type === 'todo' && Array.isArray(ev.todos)) {
            setTodos(ev.todos);
            return;
          }
          if (ev.type === 'approval_request') {
            setApprovals((prev) => [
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
            ]);
            return;
          }
          if (ev.type === 'ask_request') {
            setAsks((prev) => [
              ...prev,
              {
                kind: 'ask',
                key: now,
                id: ev.id,
                question: ev.question,
                options: ev.options ?? [],
                answer: null,
              },
            ]);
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
        },
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        appToast.error(err instanceof Error ? err.message : '智能体请求失败');
      }
    } finally {
      abortRef.current = null;
      setStreaming(false);
      setLiveUserMsg(null);
      setLiveTurn(null);
      setApprovals([]);
      setAsks([]);
      void qc.invalidateQueries({ queryKey: ['ops-agent-thread', tid] });
      void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
    }
  };

  const persistedMessages = threadDetailQuery.data?.messages ?? [];
  const transcript = useMemo(() => buildTranscript(persistedMessages), [persistedMessages]);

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
      <PageShell>
        <PageHeader title="智能体" subtitle="AI 运维智能体工作台，支持多设备巡检、远程命令、文件读写与 CUA 原生桌面控制。" />
        <div className="p-6">
          <Card>
            <PendingRows label="正在检查智能体服务状态" />
          </Card>
        </div>
      </PageShell>
    );
  }

  const st = statusQuery.data;
  if (!st?.enabled) {
    return (
      <PageShell>
        <PageHeader title="智能体" subtitle="AI 运维智能体工作台，支持多设备巡检、远程命令、文件读写与 CUA 原生桌面控制。" />
        <div className="mx-auto max-w-2xl p-6">
          <Card>
            <CardContent className="flex flex-col items-center py-12 text-center">
              <Badge pill tone="neutral">
                默认已关闭
              </Badge>
              <h2 className="mt-3 text-lg font-semibold text-foreground">智能体功能当前未开启</h2>
              <p className="mt-2 max-w-md text-sm leading-6 text-muted-foreground">
                为保证生产环境安全可控，智能体功能默认处于关闭状态。请由超级管理员前往「系统设置 → 智能体配置」开启总开关并配置大模型接入参数。
              </p>
              {isSuper && (
                <div className="mt-6">
                  <Link to="/settings/agent">
                    <Button kind="primary">前往智能体配置</Button>
                  </Link>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </PageShell>
    );
  }

  if (!st.configured) {
    return (
      <PageShell>
        <PageHeader title="智能体" subtitle="AI 运维智能体工作台" />
        <div className="mx-auto max-w-2xl p-6">
          <Feedback title="尚未配置大模型参数">
            <p className="mb-4 text-sm text-muted-foreground">
              智能体总开关已开启，但尚未填写 API Base URL 或模型名称。请先完成模型配置。
            </p>
            {isSuper && (
              <Link to="/settings/agent">
                <Button kind="primary">配置模型参数</Button>
              </Link>
            )}
          </Feedback>
        </div>
      </PageShell>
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
            return d ? `#${d.id} ${d.name}` : `设备 #${selectedDeviceIds[0]}`;
          })()
        : `已选 ${selectedDeviceIds.length} 台设备`;

  return (
    <div
      ref={containerRef}
      className="flex h-full min-h-0 w-full flex-1 overflow-hidden bg-background text-foreground"
    >
      {/* 1. Left Thread Sidebar */}
      {sidebarOpen && !panelFull && (
        <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-card">
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Icon name="cpu" size={15} />
              <span>智能体</span>
            </div>
            <Button kind="primary" onClick={() => createMut.mutate()} disabled={createMut.isPending}>
              + 新对话
            </Button>
          </div>
          <div className="border-b border-border p-2">
            <Input
              value={threadSearch}
              onChange={(e) => setThreadSearch(e.target.value)}
              placeholder="搜索历史对话..."
              className="h-8 text-xs"
            />
          </div>
          <div className="flex-1 space-y-1 overflow-y-auto p-2">
            {filteredThreads.length === 0 ? (
              <div className="px-3 py-10 text-center text-xs text-muted-foreground">
                {threadSearch ? '未找到匹配对话' : '暂无历史对话，点击上方新建'}
              </div>
            ) : (
              filteredThreads.map((t) => {
                const isActive = t.id === activeThreadId;
                const tIds = t.deviceIds?.length ? t.deviceIds : t.deviceId ? [t.deviceId] : [];
                const scopeText =
                  tIds.length === 0
                    ? '全部设备'
                    : tIds.length === 1
                      ? `设备 #${tIds[0]}`
                      : `${tIds.length} 台设备`;
                return (
                  <div
                    key={t.id}
                    onClick={() => setActiveThreadId(t.id)}
                    className={`group flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors ${
                      isActive
                        ? 'bg-surface-raised-solid font-medium text-foreground ring-1 ring-border'
                        : 'text-muted-foreground hover:bg-surface-recessed hover:text-foreground'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      {renamingId === t.id ? (
                        <input
                          autoFocus
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onBlur={() => void handleRenameSubmit(t.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleRenameSubmit(t.id);
                            if (e.key === 'Escape') setRenamingId(null);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          className="w-full rounded border border-border bg-background px-1.5 py-0.5 text-xs text-foreground outline-none"
                        />
                      ) : (
                        <div className="truncate">{t.title || '新对话'}</div>
                      )}
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground">
                        <span>{scopeText}</span>
                        {(t.inputTokens > 0 || t.outputTokens > 0) && (
                          <span>· {formatTokens(t.inputTokens + t.outputTokens)} tok</span>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                      <button
                        type="button"
                        title="重命名"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRenamingId(t.id);
                          setRenameDraft(t.title || '');
                        }}
                        className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-surface-recessed hover:text-foreground"
                      >
                        改名
                      </button>
                      <button
                        type="button"
                        title="删除对话"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteMut.mutate(t.id);
                        }}
                        className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-destructive/15 hover:text-destructive-text"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          {isSuper && (
            <div className="border-t border-border p-2">
              <Link
                to="/settings/agent"
                className="flex items-center justify-center gap-1.5 rounded-md border border-border bg-surface-recessed px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-surface-raised-solid hover:text-foreground"
              >
                <Icon name="settings" size={13} />
                <span>模型与工具配置</span>
              </Link>
            </div>
          )}
        </aside>
      )}

      {/* 2. Center Chat Pane (powered by copied rdev conversation components) */}
      {!panelFull && (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {/* Top Header */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              kind="quiet"
              size="icon"
              onClick={() => setSidebarOpen((v) => !v)}
              title={sidebarOpen ? '收起对话列表' : '展开对话列表'}
            >
              <Icon name="menu" size={15} />
            </Button>
            <span className="max-w-[200px] truncate text-sm font-semibold text-foreground">
              {activeThread?.title || '智能体工作台'}
            </span>
            <Badge pill tone="info">
              {st.model}
            </Badge>

            {/* Multi-Device / All-Devices Picker */}
            <div className="relative" ref={pickerRef}>
              <button
                type="button"
                onClick={() => setDevicePickerOpen((v) => !v)}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface-recessed px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised-solid"
              >
                <Icon name="device" size={13} />
                <span className="max-w-[180px] truncate">{selectedDeviceLabel}</span>
                <span className="text-[10px] text-muted-foreground">▾</span>
              </button>

              {devicePickerOpen && (
                <div className="absolute left-0 top-10 z-50 w-80 rounded-xl border border-border bg-card p-2.5 shadow-xl">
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
                          void persistSelectedDevices(devices.filter((d) => d.online).map((d) => d.id))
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
                    className="mb-2 h-8 text-xs"
                  />
                  <div className="max-h-64 space-y-1 overflow-y-auto pr-0.5">
                    {filteredDevices.length === 0 ? (
                      <div className="py-6 text-center text-xs text-muted-foreground">暂无匹配设备</div>
                    ) : (
                      filteredDevices.map((d) => {
                        const checked = selectedDeviceIds.includes(d.id);
                        return (
                          <label
                            key={d.id}
                            className={`flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                              checked ? 'bg-surface-raised-solid' : 'hover:bg-surface-recessed'
                            }`}
                          >
                            <Checkbox checked={checked} onCheckedChange={() => toggleDeviceId(d.id)} />
                            <OsIcon osName={d.osName} className="size-4 shrink-0" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 truncate font-medium text-foreground">
                                <span
                                  className={`inline-block size-1.5 shrink-0 rounded-full ${
                                    d.online ? 'bg-emerald-500' : 'bg-muted-foreground/40'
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

          {/* Right Dockable Panel Toggle Buttons */}
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'desktop', label: '桌面', icon: 'monitor' },
                { id: 'terminal', label: '终端', icon: 'terminal' },
                { id: 'files', label: '文件', icon: 'folder' },
                { id: 'telemetry', label: '监控', icon: 'activity' },
              ] as const
            ).map((tab) => {
              const active = rightTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setRightTab((cur) => (cur === tab.id ? null : tab.id))}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors ${
                    active
                      ? 'border-foreground/30 bg-surface-raised-solid text-foreground'
                      : 'border-border bg-transparent text-muted-foreground hover:bg-surface-recessed hover:text-foreground'
                  }`}
                >
                  <Icon name={tab.icon} size={13} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </header>

        {/* Selected Device Chips Bar */}
        {selectedDeviceIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-surface-recessed/50 px-4 py-1.5">
            <span className="text-[11px] text-muted-foreground">当前作用设备：</span>
            {selectedDeviceIds.map((id) => {
              const d = devices.find((x) => x.id === id);
              return (
                <span
                  key={id}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-[11px] text-foreground"
                >
                  <span
                    className={`inline-block size-1.5 rounded-full ${
                      d?.online ? 'bg-emerald-500' : 'bg-muted-foreground/40'
                    }`}
                  />
                  <span>{d ? `#${d.id} ${d.name}` : `#${id}`}</span>
                  <button
                    type="button"
                    onClick={() => toggleDeviceId(id)}
                    className="ml-0.5 text-muted-foreground hover:text-foreground"
                    title="移出范围"
                  >
                    ×
                  </button>
                </span>
              );
            })}
            <button
              type="button"
              onClick={() => void persistSelectedDevices([])}
              className="ml-1 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              切换为全部设备
            </button>
          </div>
        )}

        {/* Messages Transcript */}
        <div className="flex-1 overflow-y-auto px-4 py-5">
          <div className="mx-auto max-w-3xl space-y-5">
            {transcript.length === 0 && !liveUserMsg && (
              <div className="py-10 text-center">
                <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl border border-border bg-card text-foreground">
                  <Icon name="cpu" size={20} />
                </div>
                <div className="text-base font-semibold text-foreground">AuroraOps 运维智能体已就绪</div>
                <p className="mx-auto mt-1.5 max-w-lg text-xs leading-5 text-muted-foreground">
                  支持单台、多台或全量终端协同诊断、远程命令执行、文件读写与 CUA 原生桌面自动化操作；支持输入 `/new`、`/all`、`/online` 快捷命令。
                </p>
                <div className="mt-6 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {QUICK_PROMPTS.map((q) => (
                    <button
                      key={q.title}
                      type="button"
                      onClick={() => void handleSend(q.text)}
                      className="rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:border-foreground/30 hover:bg-surface-raised-solid"
                    >
                      <div className="text-xs font-semibold text-foreground">{q.title}</div>
                      <div className="mt-1 text-xs leading-5 text-muted-foreground">{q.text}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {transcript.map((entry) =>
              entry.kind === 'user' ? (
                <div key={`u-${entry.id}`} className="group/message flex flex-col items-end">
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl border border-border bg-surface-raised-solid px-4 py-2.5 text-sm leading-relaxed text-foreground">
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
                <TurnView
                  key={`t-${entry.turn.key}`}
                  turn={entry.turn}
                  t={agentT}
                  onAddToChat={handleAddToChat}
                />
              ),
            )}

            {liveUserMsg && (
              <div className="flex justify-end">
                <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl border border-border bg-surface-raised-solid px-4 py-2.5 text-sm leading-relaxed text-foreground">
                  {liveUserMsg}
                </div>
              </div>
            )}

            {liveTurn && <TurnView turn={liveTurn} t={agentT} onAddToChat={handleAddToChat} />}
            {approvals.map((item) => (
              <ApprovalCard
                key={item.id}
                item={item}
                t={agentT}
                onDecide={(decision) => {
                  if (!activeThreadId || !token) return;
                  setApprovals((prev) =>
                    prev.map((a) => (a.id === item.id ? { ...a, state: decision } : a)),
                  );
                  if (decision === 'always') setPermMode('auto');
                  void approveAgentTool(token, activeThreadId, item.id, decision).catch((err) => {
                    appToast.error(err instanceof Error ? err.message : '审批提交失败');
                  });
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
                  setAsks((prev) =>
                    prev.map((a) => (a.id === item.id ? { ...a, answer } : a)),
                  );
                  void answerAgentAsk(token, activeThreadId, item.id, answer).catch((err) => {
                    appToast.error(err instanceof Error ? err.message : '提交回答失败');
                  });
                }}
              />
            ))}
            <div ref={scrollEndRef} />
          </div>
        </div>

        {/* rdev-style Todo Banner + Composer */}
        <footer className="border-t border-border bg-background px-4 py-3">
          <div className="mx-auto max-w-3xl space-y-2">
            {todos.length > 0 && <TodoCard todos={todos} t={agentT} />}
            <div className="rounded-xl border border-border bg-card p-2.5 focus-within:border-foreground/30">
              {images.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2">
                  {images.map((img, i) => (
                    <div
                      key={`${img.name}-${i}`}
                      className="relative overflow-hidden rounded-md border border-border bg-surface-recessed"
                    >
                      {img.previewUrl && (
                        <img
                          src={img.previewUrl}
                          alt={img.name}
                          className="h-14 w-14 object-cover"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                        className="absolute right-0.5 top-0.5 rounded bg-black/70 px-1 text-[10px] text-white"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <Textarea
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={(e) => {
                  if (e.clipboardData?.files?.length) {
                    void attachImageFiles(e.clipboardData.files);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={
                  streaming
                    ? '智能体执行中：可直接输入内容并回车向当前轮次发送实时引导，或输入 /stop 停止...'
                    : `向智能体发送运维指令（目标：${selectedDeviceLabel}；支持粘贴截图与 /compact /new /all /online）...`
                }
                className="min-h-[44px] w-full resize-none border-0 bg-transparent p-1 text-sm text-foreground shadow-none focus-visible:ring-0"
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
                <div className="flex flex-wrap items-center gap-2">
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
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-7 items-center rounded-md border border-border bg-surface-recessed px-2 text-[11px] text-muted-foreground transition-colors hover:bg-surface-raised-solid hover:text-foreground"
                  >
                    + 图片
                  </button>
                  <div className="w-28">
                    <Select value={permMode} onValueChange={(v) => setPermMode(v as AgentPermMode)}>
                      <SelectTrigger className="h-7 text-[11px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="auto">权限: 自动</SelectItem>
                        <SelectItem value="ask">权限: 高危审批</SelectItem>
                        <SelectItem value="ask_all">权限: 全部审批</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="w-28">
                    <Select value={reasoningOverride} onValueChange={setReasoningOverride}>
                      <SelectTrigger className="h-7 text-[11px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="default">推理: 默认</SelectItem>
                        <SelectItem value="off">推理: 关闭</SelectItem>
                        <SelectItem value="low">推理: 低</SelectItem>
                        <SelectItem value="medium">推理: 中</SelectItem>
                        <SelectItem value="high">推理: 高</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {st.allowCua && (
                    <Badge pill tone="neutral">
                      CUA 桌面
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {activeThread && (activeThread.inputTokens > 0 || activeThread.outputTokens > 0) && (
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
                  {streaming ? (
                    <>
                      {input.trim() && (
                        <Button kind="secondary" onClick={() => void handleSend()}>
                          发送引导
                        </Button>
                      )}
                      <Button kind="destructive" onClick={handleStop}>
                        停止
                      </Button>
                    </>
                  ) : (
                    <Button
                      kind="primary"
                      onClick={() => void handleSend()}
                      disabled={!input.trim() && images.length === 0}
                    >
                      发送
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </footer>
      </section>
      )}

      {/* Draggable Split Resize Handle */}
      {rightTab && !panelFull && (
        <div
          role="separator"
          aria-orientation="vertical"
          title="拖拽调整右侧面板宽度"
          onPointerDown={startPanelResize}
          className="group relative w-1 shrink-0 cursor-col-resize bg-border/60 transition-colors hover:bg-primary/60"
        />
      )}

      {/* 3. Right Dockable Device Workspace Panel (rdev AgentRightPanel 1:1 alignment) */}
      {rightTab && (
        <aside
          style={panelFull ? undefined : { width: `${panelWidthPct}%` }}
          className={
            panelFull
              ? 'flex min-h-0 min-w-0 flex-1 flex-col bg-card'
              : 'flex min-h-0 min-w-[360px] max-w-[75%] shrink-0 flex-col bg-card'
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {/* Tab switcher inside right panel */}
              <div className="inline-flex items-center rounded-md border border-border bg-surface-recessed p-0.5">
                {(
                  [
                    { id: 'desktop', label: '桌面' },
                    { id: 'terminal', label: '终端' },
                    { id: 'files', label: '文件' },
                    { id: 'telemetry', label: '监控' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setRightTab(item.id)}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                      rightTab === item.id
                        ? 'bg-card text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="w-44">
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
              {panelDeviceRow && (
                <Badge dot tone={panelDeviceRow.online ? 'positive' : 'neutral'}>
                  {panelDeviceRow.online ? '在线' : '离线'}
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-1">
              <Button
                kind="quiet"
                size="icon"
                onClick={() => setPanelFull((v) => !v)}
                title={panelFull ? '恢复左右分屏' : '最大化右侧面板'}
              >
                {panelFull ? '⤢' : '⤢'}
              </Button>
              <Button
                kind="quiet"
                size="icon"
                onClick={() => {
                  setPanelFull(false);
                  setRightTab(null);
                }}
                title="关闭右侧面板"
              >
                ×
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto p-3">
            {!effectivePanelDeviceId ? (
              <Feedback title="暂无可用设备">请先接入至少一台设备。</Feedback>
            ) : panelDeviceDetailQuery.isPending ? (
              <PendingRows label="正在加载设备工作区..." />
            ) : panelDeviceDetailQuery.data ? (
              <Suspense fallback={<PendingRows label="正在加载模块..." />}>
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
        </aside>
      )}
    </div>
  );
}
