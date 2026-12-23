import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  createAgentThread,
  deleteAgentThread,
  getAgentStatus,
  getAgentThread,
  listAgentThreads,
  streamAgentChat,
  updateAgentThread,
  type AgentMessage,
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

interface LiveToolStep {
  id: string;
  name: string;
  args: string;
  summary?: string;
  result?: string;
  isError?: boolean;
  running: boolean;
}

const QUICK_PROMPTS = [
  { title: '全量设备巡检', text: '巡检所有在线设备的系统版本、IP 与运行状态，汇总输出表格' },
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

/** Lightweight rdev-style Markdown renderer for fenced code blocks + inline code + paragraphs. */
function MessageMarkdown({ text }: { text: string }) {
  const parts = useMemo(() => {
    const out: Array<{ kind: 'text' | 'code'; lang?: string; content: string }> = [];
    const regex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      if (m.index > last) {
        out.push({ kind: 'text', content: text.slice(last, m.index) });
      }
      out.push({ kind: 'code', lang: m[1] || 'text', content: m[2] });
      last = regex.lastIndex;
    }
    if (last < text.length) {
      out.push({ kind: 'text', content: text.slice(last) });
    }
    return out;
  }, [text]);

  return (
    <div className="space-y-2.5 text-sm leading-relaxed text-foreground">
      {parts.map((part, idx) =>
        part.kind === 'code' ? (
          <div key={idx} className="overflow-hidden rounded-lg border border-border bg-surface-recessed">
            <div className="flex items-center justify-between border-b border-border px-3 py-1 text-[11px] text-muted-foreground">
              <span className="font-mono">{part.lang}</span>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(part.content);
                  appToast.success('已复制代码');
                }}
                className="rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-surface-raised-solid hover:text-foreground"
              >
                复制
              </button>
            </div>
            <pre className="max-h-96 overflow-auto p-3 font-mono text-xs leading-5 text-foreground">
              {part.content}
            </pre>
          </div>
        ) : (
          <div key={idx} className="whitespace-pre-wrap break-words">
            {part.content}
          </div>
        ),
      )}
    </div>
  );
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

  // Multi-device scope state ([] = 全部设备)
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<number[]>([]);
  const [devicePickerOpen, setDevicePickerOpen] = useState(false);
  const [deviceSearch, setDeviceSearch] = useState('');
  const pickerRef = useRef<HTMLDivElement | null>(null);

  // Right dockable panel (rdev style: Desktop / Terminal / Files / Telemetry)
  const [rightTab, setRightTab] = useState<RightPanelTab>(null);
  const [panelDeviceId, setPanelDeviceId] = useState<number>(0);

  // Composer & live streaming state
  const [input, setInput] = useState('');
  const [reasoningOverride, setReasoningOverride] = useState<string>('default');
  const [streaming, setStreaming] = useState(false);
  const [liveUserMsg, setLiveUserMsg] = useState<string | null>(null);
  const [liveReasoning, setLiveReasoning] = useState('');
  const [liveText, setLiveText] = useState('');
  const [liveTools, setLiveTools] = useState<LiveToolStep[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const threads = threadsQuery.data?.list ?? [];
  const filteredThreads = useMemo(() => {
    const kw = threadSearch.trim().toLowerCase();
    if (!kw) return threads;
    return threads.filter((t) => (t.title || '').toLowerCase().includes(kw));
  }, [threads, threadSearch]);

  // Close device picker on outside click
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

  // Select first thread automatically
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

  // Keep right-panel device synced with selected devices (or first online device)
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
  }, [threadDetailQuery.data?.messages?.length, liveText, liveReasoning, liveTools.length]);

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
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || streaming || !token) return;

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

    setInput('');
    setStreaming(true);
    setLiveUserMsg(text);
    setLiveReasoning('');
    setLiveText('');
    setLiveTools([]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamAgentChat(
        token,
        tid,
        {
          message: text,
          deviceIds: selectedDeviceIds,
          reasoningEffort: reasoningOverride === 'default' ? undefined : reasoningOverride,
        },
        (ev: AgentStreamEvent) => {
          switch (ev.type) {
            case 'reasoning':
              setLiveReasoning((prev) => prev + (ev.delta || ''));
              break;
            case 'text_delta':
              setLiveText((prev) => prev + (ev.delta || ''));
              break;
            case 'tool_start':
              setLiveTools((prev) => [
                ...prev,
                {
                  id: ev.id,
                  name: ev.name,
                  args: ev.args || '{}',
                  summary: ev.summary,
                  running: true,
                },
              ]);
              break;
            case 'tool_end':
              setLiveTools((prev) =>
                prev.map((item) =>
                  item.id === ev.id
                    ? { ...item, result: ev.result, isError: ev.isError, running: false }
                    : item,
                ),
              );
              break;
            case 'error':
              appToast.error(ev.message || '智能体执行出错');
              break;
            case 'done':
              break;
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
      setLiveReasoning('');
      setLiveText('');
      setLiveTools([]);
      void qc.invalidateQueries({ queryKey: ['ops-agent-thread', tid] });
      void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
    }
  };

  const persistedMessages = threadDetailQuery.data?.messages ?? [];
  const toolResultByCallId = useMemo(() => {
    const map = new Map<string, AgentMessage>();
    for (const m of persistedMessages) {
      if (m.role === 'tool' && m.toolCallId) {
        map.set(m.toolCallId, m);
      }
    }
    return map;
  }, [persistedMessages]);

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
    <div className="flex h-[calc(100vh-3.5rem)] min-h-[540px] w-full overflow-hidden bg-background text-foreground">
      {/* 1. Left Thread Sidebar (rdev-style) */}
      {sidebarOpen && (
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

      {/* 2. Center Chat Pane */}
      <section className="flex min-w-0 flex-1 flex-col bg-background">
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

          {/* Right Dockable Panel Toggle Buttons (rdev-style) */}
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

        {/* Selected Device Chips Bar (when multi-selected) */}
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
            {persistedMessages.length === 0 && !liveUserMsg && (
              <div className="py-10 text-center">
                <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl border border-border bg-card text-foreground">
                  <Icon name="cpu" size={20} />
                </div>
                <div className="text-base font-semibold text-foreground">AuroraOps 运维智能体已就绪</div>
                <p className="mx-auto mt-1.5 max-w-lg text-xs leading-5 text-muted-foreground">
                  支持单台、多台或全量终端协同诊断、远程命令执行、文件读写与 CUA 原生桌面自动化操作；点击右上角可随时展开右侧桌面 / 终端 / 文件实时联动观察。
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

            {persistedMessages
              .filter((m) => m.role !== 'tool')
              .map((m) => {
                const calls = parseToolCalls(m.toolCallsJson);
                if (m.role === 'user') {
                  return (
                    <div key={m.id} className="flex justify-end">
                      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl border border-border bg-surface-raised-solid px-4 py-2.5 text-sm leading-relaxed text-foreground">
                        {m.content}
                      </div>
                    </div>
                  );
                }
                return (
                  <div key={m.id} className="space-y-2.5">
                    {m.reasoning && (
                      <details className="rounded-lg border border-border bg-surface-recessed/70 px-3 py-2 text-xs">
                        <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
                          思考过程
                        </summary>
                        <pre className="mt-2 whitespace-pre-wrap border-l-2 border-border pl-3 font-sans text-xs leading-5 text-muted-foreground">
                          {m.reasoning}
                        </pre>
                      </details>
                    )}
                    {calls.length > 0 && (
                      <div className="space-y-1.5">
                        {calls.map((tc) => {
                          const res = toolResultByCallId.get(tc.id);
                          return (
                            <details
                              key={tc.id}
                              className="rounded-lg border border-border bg-card px-3 py-2 text-xs"
                            >
                              <summary className="flex cursor-pointer select-none items-center justify-between gap-2">
                                <span className="font-mono text-foreground">
                                  工具调用 · <strong>{tc.name}</strong>
                                </span>
                                <Badge pill tone={res?.isError ? 'destructive' : 'positive'}>
                                  {res?.isError ? '失败' : '已完成'}
                                </Badge>
                              </summary>
                              <div className="mt-2 space-y-2 border-t border-border pt-2">
                                <div>
                                  <div className="text-[11px] text-muted-foreground">调用参数：</div>
                                  <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-surface-recessed p-2 font-mono text-[11px] text-foreground">
                                    {tc.arguments}
                                  </pre>
                                </div>
                                {res && (
                                  <div>
                                    <div className="text-[11px] text-muted-foreground">执行输出：</div>
                                    <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-surface-recessed p-2 font-mono text-[11px] text-foreground">
                                      {res.content}
                                    </pre>
                                  </div>
                                )}
                              </div>
                            </details>
                          );
                        })}
                      </div>
                    )}
                    {m.content && (
                      <div className="group rounded-2xl border border-border bg-card px-4 py-3">
                        <MessageMarkdown text={m.content} />
                        <div className="mt-2 flex items-center justify-end gap-2 border-t border-border/60 pt-1.5 opacity-0 transition-opacity group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(m.content);
                              appToast.success('已复制回复内容');
                            }}
                            className="rounded px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-surface-recessed hover:text-foreground"
                          >
                            复制回复
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

            {/* Live Streaming Turn */}
            {liveUserMsg && (
              <>
                <div className="flex justify-end">
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl border border-border bg-surface-raised-solid px-4 py-2.5 text-sm leading-relaxed text-foreground">
                    {liveUserMsg}
                  </div>
                </div>
                <div className="space-y-2.5">
                  {liveReasoning && (
                    <details
                      open
                      className="rounded-lg border border-border bg-surface-recessed/70 px-3 py-2 text-xs"
                    >
                      <summary className="cursor-pointer select-none font-medium text-muted-foreground">
                        正在思考...
                      </summary>
                      <pre className="mt-2 whitespace-pre-wrap border-l-2 border-border pl-3 font-sans text-xs leading-5 text-muted-foreground">
                        {liveReasoning}
                      </pre>
                    </details>
                  )}
                  {liveTools.map((tc) => (
                    <details
                      key={tc.id}
                      open={tc.running}
                      className="rounded-lg border border-border bg-card px-3 py-2 text-xs"
                    >
                      <summary className="flex cursor-pointer select-none items-center justify-between gap-2">
                        <span className="font-mono text-foreground">
                          {tc.summary || tc.name}{' '}
                          <span className="text-muted-foreground">({tc.name})</span>
                        </span>
                        <Badge pill tone={tc.running ? 'warning' : tc.isError ? 'destructive' : 'positive'}>
                          {tc.running ? '执行中...' : tc.isError ? '失败' : '已完成'}
                        </Badge>
                      </summary>
                      <div className="mt-2 space-y-2 border-t border-border pt-2">
                        <pre className="max-h-36 overflow-auto rounded-md bg-surface-recessed p-2 font-mono text-[11px] text-foreground">
                          {tc.args}
                        </pre>
                        {tc.result !== undefined && (
                          <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-surface-recessed p-2 font-mono text-[11px] text-foreground">
                            {tc.result}
                          </pre>
                        )}
                      </div>
                    </details>
                  ))}
                  <div className="rounded-2xl border border-border bg-card px-4 py-3">
                    {liveText ? (
                      <MessageMarkdown text={liveText} />
                    ) : (
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="inline-block size-2 animate-pulse rounded-full bg-emerald-500" />
                        <span>正在思考与调度终端工具...</span>
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
            <div ref={scrollEndRef} />
          </div>
        </div>

        {/* rdev-style Bottom Composer */}
        <footer className="border-t border-border bg-background px-4 py-3">
          <div className="mx-auto max-w-3xl rounded-xl border border-border bg-card p-2.5 focus-within:border-foreground/30">
            <Textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={`向智能体发送运维指令（目标：${selectedDeviceLabel}；Enter 发送，Shift + Enter 换行）...`}
              disabled={streaming}
              className="min-h-[44px] w-full resize-none border-0 bg-transparent p-1 text-sm text-foreground shadow-none focus-visible:ring-0"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
              <div className="flex flex-wrap items-center gap-2">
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
                {st.allowExec && (
                  <Badge pill tone="neutral">
                    Shell
                  </Badge>
                )}
                {st.allowFiles && (
                  <Badge pill tone="neutral">
                    文件
                  </Badge>
                )}
              </div>
              <div className="flex items-center gap-2">
                {streaming ? (
                  <Button kind="destructive" onClick={handleStop}>
                    停止生成
                  </Button>
                ) : (
                  <Button kind="primary" onClick={() => void handleSend()} disabled={!input.trim()}>
                    发送
                  </Button>
                )}
              </div>
            </div>
          </div>
        </footer>
      </section>

      {/* 3. Right Dockable Device Workspace Panel (rdev-style side-by-side) */}
      {rightTab && (
        <aside className="flex w-[46%] min-w-[420px] max-w-[760px] shrink-0 flex-col border-l border-border bg-card">
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="w-48">
                <Select
                  value={String(effectivePanelDeviceId)}
                  onValueChange={(v) => setPanelDeviceId(Number(v) || 0)}
                >
                  <SelectTrigger className="h-8 text-xs">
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
            <Button kind="quiet" size="icon" onClick={() => setRightTab(null)} title="关闭右侧面板">
              ×
            </Button>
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
