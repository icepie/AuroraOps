import { useEffect, useMemo, useRef, useState } from 'react';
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
import { getDevices } from '../../api/operations';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Feedback,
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
  '巡检所有在线设备的系统版本、IP 与运行状态',
  '检查当前选中设备的 CPU、内存与磁盘占用情况',
  '列出当前设备可用的 CUA 原生桌面自动化工具',
  '查看当前设备主机名、网络接口与运行时间',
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
    queryFn: ({ signal }) => getDevices(token, { page: 1, pageSize: 200, name: '', status: '', groupId: '' }, signal),
  });

  const [activeThreadId, setActiveThreadId] = useState<number | null>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState<number>(0);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [liveUserMsg, setLiveUserMsg] = useState<string | null>(null);
  const [liveReasoning, setLiveReasoning] = useState('');
  const [liveText, setLiveText] = useState('');
  const [liveTools, setLiveTools] = useState<LiveToolStep[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const threads = threadsQuery.data?.list ?? [];
  const devices = devicesQuery.data?.list ?? [];

  useEffect(() => {
    if (activeThreadId === null && threads.length > 0) {
      setActiveThreadId(threads[0].id);
      setSelectedDeviceId(threads[0].deviceId || 0);
    }
  }, [activeThreadId, threads]);

  const threadDetailQuery = useQuery({
    queryKey: ['ops-agent-thread', activeThreadId],
    enabled: Boolean(token && statusQuery.data?.enabled && activeThreadId),
    queryFn: ({ signal }) => getAgentThread(token, activeThreadId!, signal),
  });

  useEffect(() => {
    if (threadDetailQuery.data?.thread) {
      setSelectedDeviceId(threadDetailQuery.data.thread.deviceId || 0);
    }
  }, [threadDetailQuery.data?.thread]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [threadDetailQuery.data?.messages?.length, liveText, liveReasoning, liveTools.length]);

  const createMut = useMutation({
    mutationFn: () => createAgentThread(token, { title: '新对话', deviceId: selectedDeviceId }),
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

  const handleDeviceChange = async (nextVal: string) => {
    const devId = Number(nextVal) || 0;
    setSelectedDeviceId(devId);
    if (activeThreadId) {
      try {
        await updateAgentThread(token, activeThreadId, { deviceId: devId });
        void qc.invalidateQueries({ queryKey: ['ops-agent-threads'] });
      } catch {
        /* ignore */
      }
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
        const created = await createAgentThread(token, { title: '新对话', deviceId: selectedDeviceId });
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
        { message: text, deviceId: selectedDeviceId },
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

  // Map tool result messages by toolCallId for compact rendering inside assistant bubbles.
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
              <Badge tone="neutral">默认已关闭</Badge>
              <h2 className="mt-3 text-lg font-semibold">智能体功能当前未开启</h2>
              <p className="mt-2 max-w-md text-sm text-[var(--muted)]">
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
            <p className="mb-4 text-sm text-[var(--muted)]">
              智能体总开关已开启，但尚未填写 API Base URL 或模型名称。请先完成模型配置。
            </p>
            {isSuper && (
              <Link to="/settings/agent">
                <Button kind="primary">
                  配置模型参数
                </Button>
              </Link>
            )}
          </Feedback>
        </div>
      </PageShell>
    );
  }

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? null;

  return (
    <PageShell className="flex h-[calc(100vh-3.5rem)] flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar: Threads */}
        <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface-subtle)]">
          <div className="flex items-center justify-between border-b border-[var(--border)] p-3">
            <div className="text-sm font-semibold">智能体对话</div>
            <Button kind="primary" onClick={() => createMut.mutate()} disabled={createMut.isPending}>
              + 新对话
            </Button>
          </div>
          <div className="flex-1 space-y-1 overflow-y-auto p-2">
            {threads.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-[var(--muted)]">暂无历史对话，点击上方新建</div>
            ) : (
              threads.map((t) => {
                const isActive = t.id === activeThreadId;
                return (
                  <div
                    key={t.id}
                    onClick={() => setActiveThreadId(t.id)}
                    className={`group flex cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs transition-colors ${
                      isActive
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--text)]'
                        : 'text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{t.title || '新对话'}</div>
                      <div className="mt-0.5 truncate text-[11px] opacity-70">
                        {t.deviceId ? `设备 #${t.deviceId}` : '全局会话'}
                      </div>
                    </div>
                    <button
                      type="button"
                      title="删除对话"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteMut.mutate(t.id);
                      }}
                      className="rounded px-1.5 py-0.5 text-[11px] opacity-0 hover:bg-red-500/15 hover:text-red-500 group-hover:opacity-100"
                    >
                      删除
                    </button>
                  </div>
                );
              })
            )}
          </div>
          {isSuper && (
            <div className="border-t border-[var(--border)] p-2.5">
              <Link
                to="/settings/agent"
                className="block rounded-md px-2.5 py-1.5 text-center text-xs text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
              >
                ⚙ 模型与工具配置
              </Link>
            </div>
          )}
        </aside>

        {/* Right Main Chat Area */}
        <section className="flex min-w-0 flex-1 flex-col bg-[var(--surface)]">
          {/* Top Bar */}
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="truncate text-sm font-semibold">{activeThread?.title || '智能体工作台'}</span>
              <Badge tone="info">{st.model}</Badge>
              {st.allowCua && <Badge tone="neutral">CUA 桌面</Badge>}
              {st.allowExec && <Badge tone="neutral">命令执行</Badge>}
              {st.allowFiles && <Badge tone="neutral">文件读写</Badge>}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-[var(--muted)]">默认目标设备：</span>
              <div className="w-56">
                <Select value={String(selectedDeviceId)} onValueChange={(v) => void handleDeviceChange(v)}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder="自动 / 全局设备" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">自动 / 全局多设备</SelectItem>
                    {devices.map((d) => (
                      <SelectItem key={d.id} value={String(d.id)}>
                        #{d.id} {d.name} {d.online ? '(在线)' : '(离线)'}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </header>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto px-4 py-4">
            <div className="mx-auto max-w-4xl space-y-4">
              {persistedMessages.length === 0 && !liveUserMsg && (
                <div className="py-10 text-center">
                  <div className="text-base font-semibold">AuroraOps 运维智能体已就绪</div>
                  <p className="mt-1.5 text-xs text-[var(--muted)]">
                    可直接向我提问设备状态、执行诊断命令、读写远程文件，或通过 CUA Driver 执行原生桌面自动化操作。
                  </p>
                  <div className="mt-6 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {QUICK_PROMPTS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => void handleSend(q)}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-left text-xs text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-hover)]"
                      >
                        {q}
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
                        <div className="max-w-[82%] whitespace-pre-wrap rounded-2xl bg-[var(--accent)] px-4 py-2.5 text-sm text-white">
                          {m.content}
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div key={m.id} className="space-y-2">
                      {m.reasoning && (
                        <details className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-xs">
                          <summary className="cursor-pointer font-medium text-[var(--muted)]">思考过程</summary>
                          <pre className="mt-2 whitespace-pre-wrap font-sans text-xs text-[var(--muted)]">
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
                                className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-xs"
                              >
                                <summary className="flex cursor-pointer items-center justify-between gap-2 font-mono">
                                  <span>
                                    工具调用: <strong>{tc.name}</strong>
                                  </span>
                                  <Badge tone={res?.isError ? 'destructive' : 'positive'}>
                                    {res?.isError ? '失败' : '已完成'}
                                  </Badge>
                                </summary>
                                <div className="mt-2 space-y-2 border-t border-[var(--border)] pt-2">
                                  <div>
                                    <div className="text-[11px] text-[var(--muted)]">参数：</div>
                                    <pre className="mt-0.5 max-h-40 overflow-auto rounded bg-black/20 p-2 font-mono text-[11px]">
                                      {tc.arguments}
                                    </pre>
                                  </div>
                                  {res && (
                                    <div>
                                      <div className="text-[11px] text-[var(--muted)]">输出：</div>
                                      <pre className="mt-0.5 max-h-60 overflow-auto rounded bg-black/20 p-2 font-mono text-[11px] whitespace-pre-wrap">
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
                        <div className="whitespace-pre-wrap rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-3 text-sm leading-relaxed">
                          {m.content}
                        </div>
                      )}
                    </div>
                  );
                })}

              {/* Live Streaming Turn */}
              {liveUserMsg && (
                <>
                  <div className="flex justify-end">
                    <div className="max-w-[82%] whitespace-pre-wrap rounded-2xl bg-[var(--accent)] px-4 py-2.5 text-sm text-white">
                      {liveUserMsg}
                    </div>
                  </div>
                  <div className="space-y-2">
                    {liveReasoning && (
                      <details open className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-xs">
                        <summary className="cursor-pointer font-medium text-[var(--muted)]">正在思考...</summary>
                        <pre className="mt-2 whitespace-pre-wrap font-sans text-xs text-[var(--muted)]">
                          {liveReasoning}
                        </pre>
                      </details>
                    )}
                    {liveTools.map((tc) => (
                      <details
                        key={tc.id}
                        open={tc.running}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-xs"
                      >
                        <summary className="flex cursor-pointer items-center justify-between gap-2 font-mono">
                          <span>
                            {tc.summary || tc.name} <span className="opacity-60">({tc.name})</span>
                          </span>
                          <Badge tone={tc.running ? 'warning' : tc.isError ? 'destructive' : 'positive'}>
                            {tc.running ? '执行中...' : tc.isError ? '失败' : '完成'}
                          </Badge>
                        </summary>
                        <div className="mt-2 space-y-2 border-t border-[var(--border)] pt-2">
                          <pre className="max-h-36 overflow-auto rounded bg-black/20 p-2 font-mono text-[11px]">
                            {tc.args}
                          </pre>
                          {tc.result !== undefined && (
                            <pre className="max-h-60 overflow-auto rounded bg-black/20 p-2 font-mono text-[11px] whitespace-pre-wrap">
                              {tc.result}
                            </pre>
                          )}
                        </div>
                      </details>
                    ))}
                    <div className="whitespace-pre-wrap rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-3 text-sm leading-relaxed">
                      {liveText || (streaming ? '正在思考与调用工具...' : '')}
                    </div>
                  </div>
                </>
              )}
              <div ref={scrollEndRef} />
            </div>
          </div>

          {/* Composer */}
          <footer className="border-t border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="mx-auto flex max-w-4xl items-end gap-2">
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
                placeholder="输入运维指令或问题（Enter 发送，Shift + Enter 换行）..."
                disabled={streaming}
                className="min-h-[44px] flex-1 resize-none"
              />
              {streaming ? (
                <Button kind="destructive" onClick={handleStop}>
                  停止
                </Button>
              ) : (
                <Button kind="primary" onClick={() => void handleSend()} disabled={!input.trim()}>
                  发送
                </Button>
              )}
            </div>
          </footer>
        </section>
      </div>
    </PageShell>
  );
}
