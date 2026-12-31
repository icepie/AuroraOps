/* Adapted from rdev/web/ui/components/agent/chat-pane.tsx (get-bb/bb ChatPaneView + ComposerBox). */
import { Fragment, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import type {
  AgentImageAttachment,
  AgentModelInfo,
  AgentPermMode,
  AgentQueueItem,
  AgentThread,
} from '../../../api/agent';
import type { DeviceRow } from '../../../api/contracts';
import { ConversationTimeline } from '../../../components/bb/conversation';
import { OsIcon } from '../../../components/bb/os-icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../components/bb/tooltip';
import {
  appToast,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Icon,
  type IconName,
  Textarea,
} from '../../../components/ui';
import { ApprovalCard } from './approval-card';
import { AskCard } from './ask-card';
import { agentT, cn, copyText } from './compat';
import { ContextWindowIndicator } from './context-window-indicator';
import { HistorySearch } from './history-search';
import { MessageActionBar } from './message-action-bar';
import { QueueCards } from './queue-cards';
import { ChildTranscript } from './child-transcript';
import { ScrollToBottomButton } from './scroll-to-bottom-button';
import type { ExecutableSlashCommand } from './slash-command';
import { TodoCard } from './todo-card';
import { TurnView } from './turn-view';
import { ThreadNavigation } from './thread-navigation';
import { observeTranscriptResize } from './transcript-resize';
import { AgentConnectionError } from './connection-error';
import { agentMessageUrl } from './agent-route';
import type { ApprovalItem, AskItem, TodoItem, TurnItem } from './types';
import type { SubagentRun } from './stream-transitions';

export type AgentDisplayEntry =
  | { kind: 'user'; id: number; text: string; createdAt?: string }
  | { kind: 'turn'; turn: TurnItem };

export type AgentSlashCommand = ExecutableSlashCommand & {
  label: string;
  desc: string;
  icon: IconName;
};

export type AgentPendingImage = AgentImageAttachment;

export const AGENT_PERM_MODES: Array<{
  mode: AgentPermMode;
  label: string;
  hint: string;
  icon: IconName;
}> = [
  { mode: 'auto', label: '完全访问', hint: '本轮及后续执行的工具调用自动批准', icon: 'unlock' },
  { mode: 'ask', label: '写操作需批准', hint: '危险工具执行前询问', icon: 'folderEdit' },
  { mode: 'ask_all', label: '始终询问', hint: '每次工具调用都询问', icon: 'securityCheck' },
];

const REASONING_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'default', label: '默认' },
  { value: 'off', label: '关闭' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
];

const PROMPT_STARTERS: ReadonlyArray<{ label: string; desc: string; icon: IconName }> = [
  { label: '检查设备运行状态', desc: '排查 CPU、内存、磁盘与核心服务健康度', icon: 'activity' },
  { label: '分析近期异常日志', desc: '定位系统报错、崩溃记录或权限异常', icon: 'alert' },
  { label: '查看硬件与系统信息', desc: '核对系统版本、架构、内核与外设清单', icon: 'cpu' },
  { label: '检查磁盘空间使用情况', desc: '找出占用过高的目录与可清理大文件', icon: 'disk' },
];

export interface AgentChatPaneProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  rightPanelOpen: boolean;
  onToggleRightPanel: () => void;

  serviceEnabled: boolean;
  modelName: string;
  /* Provider model catalog + per-thread switch (thread model overrides the
   * global default on the next run). */
  models: AgentModelInfo[];
  onModelChange: (model: string) => void;
  activeThread: AgentThread | null;
  streaming: boolean;
  paused?: boolean;
  reconnecting: boolean;
  compacting: boolean;

  transcript: AgentDisplayEntry[];
  lastTurnKey: number | null;
  liveUserMsg: string | null;
  liveTurn: TurnItem | null;
  approvals: ApprovalItem[];
  asks: AskItem[];
  todos: TodoItem[];
  /* Lazy history: load older message pages before the loaded window. */
  hasMoreHistory?: boolean;
  loadingHistory?: boolean;
  onLoadEarlier?: () => void;
  queue: AgentQueueItem[];
  queueBusy?: boolean;
  onUpdateQueued: (id: string, text: string) => void;
  onRemoveQueued: (id: string) => void;
  onPromoteQueued: (id: string) => void;
  onMoveQueued: (id: string, direction: -1 | 1) => void;

  copiedUserId: number | null;
  onCopyUserMessage: (id: number, text: string) => void;
  onAddToChat: (text: string) => void;
  onApprove: (id: string, decision: 'approved' | 'always' | 'denied') => void;
  onAnswerAsk: (id: string, answer: string) => void;

  transcriptRef: RefObject<HTMLDivElement | null>;
  scrollEndRef: RefObject<HTMLDivElement | null>;
  scrollAtBottom: boolean;
  onScrollAtBottomChange: (atBottom: boolean) => void;

  composerRef: RefObject<HTMLTextAreaElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  input: string;
  onInputChange: (value: string) => void;
  composerError: string | null;
  images: AgentPendingImage[];
  onAttachFiles: (files: FileList) => void;
  onRemoveImage: (index: number) => void;

  slashOpen: boolean;
  slashFiltered: AgentSlashCommand[];
  slashIndex: number;
  onSlashIndexChange: (index: number) => void;
  onSlashDismiss: () => void;
  onAcceptSlash: (cmd: AgentSlashCommand) => void;

  reasoningOverride: string;
  onReasoningChange: (value: string) => void;
  permMode: AgentPermMode;
  onPermModeChange: (mode: AgentPermMode) => void;

  selectedDeviceLabel: string;
  effectivePanelDevice: DeviceRow | null;
  onOpenDevicePicker: () => void;

  onSend: () => void;
  onStop: () => void;
  onTogglePause?: () => void;
  onRefreshThread: () => void;
  onCompactThread: () => void;
  onRenameActiveThread: () => void;
  onDeleteActiveThread: () => void;
  onSelectHistoryHit: (threadId: number, messageId: string) => void;
  /* Thread→panel linkage: open a file preview tab in the right panel. */
  onOpenFile?: (path: string) => void;
  /* Create a branch thread from a persisted message. */
  onForkMessage?: (messageId: string) => void;
  /* Branch before a user message and prefill its text for editing. */
  onEditForkMessage?: (messageId: string, text: string) => void;
  /* Restore the pre-compaction message backup of the active thread. */
  onRecoverHistory?: () => void;
  /* Persistent stream error shown above the transcript until cleared. */
  connectionError?: string | null;
  /* Optional slim banner rendered directly below the header (keeps 3-pane header seam aligned). */
  topBanner?: ReactNode;
  /* Clear the active thread's messages but keep the thread itself. */
  onResetThread?: () => void;
  /* Live delegated subagent runs for the active stream. */
  subagents?: SubagentRun[];
  onCancelSubagent?: (id: string) => void;
  onSteerSubagent?: (id: string, message: string) => void;
}

function WorkingStatusLabel({
  streaming,
  paused,
  compacting,
  reconnecting,
  currentTool,
  startedAt,
}: {
  streaming: boolean;
  paused?: boolean;
  compacting: boolean;
  reconnecting: boolean;
  currentTool: string | null;
  startedAt?: number;
}) {
  const [nowTick, setNowTick] = useState(0);
  useEffect(() => {
    if (!streaming) return;
    setNowTick(Date.now());
    const iv = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, [streaming]);

  const elapsedSeconds =
    streaming && startedAt !== undefined
      ? Math.max(0, Math.floor(((nowTick || Date.now()) - startedAt) / 1000))
      : 0;
  const label = compacting
    ? '正在压缩上下文…'
    : paused
      ? '已暂停 · 点击继续恢复执行'
      : reconnecting
        ? '正在恢复执行连接'
        : currentTool
          ? `正在使用 ${currentTool} 执行 · ${elapsedSeconds}s`
          : `正在执行 · ${elapsedSeconds}s`;
  return <>{label}</>;
}

export function AgentChatPane({
  sidebarOpen,
  onToggleSidebar,
  rightPanelOpen,
  onToggleRightPanel,
  serviceEnabled,
  modelName,
  models,
  onModelChange,
  activeThread,
  streaming,
  paused = false,
  reconnecting,
  compacting,
  transcript,
  lastTurnKey,
  liveUserMsg,
  liveTurn,
  approvals,
  asks,
  todos,
  hasMoreHistory = false,
  loadingHistory = false,
  onLoadEarlier,
  queue,
  queueBusy = false,
  onUpdateQueued,
  onRemoveQueued,
  onPromoteQueued,
  onMoveQueued,
  copiedUserId,
  onCopyUserMessage,
  onAddToChat,
  onApprove,
  onAnswerAsk,
  transcriptRef,
  scrollEndRef,
  scrollAtBottom,
  onScrollAtBottomChange,
  composerRef,
  fileInputRef,
  input,
  onInputChange,
  composerError,
  images,
  onAttachFiles,
  onRemoveImage,
  slashOpen,
  slashFiltered,
  slashIndex,
  onSlashIndexChange,
  onSlashDismiss,
  onAcceptSlash,
  reasoningOverride,
  onReasoningChange,
  permMode,
  onPermModeChange,
  selectedDeviceLabel,
  effectivePanelDevice,
  onOpenDevicePicker,
  onSend,
  onStop,
  onTogglePause,
  onRefreshThread,
  onCompactThread,
  onRenameActiveThread,
  onDeleteActiveThread,
  onSelectHistoryHit,
  onOpenFile,
  onForkMessage,
  onEditForkMessage,
  onRecoverHistory,
  connectionError,
  topBanner,
  onResetThread,
  subagents = [],
  onCancelSubagent,
  onSteerSubagent,
}: AgentChatPaneProps) {
  const selectedReasoning =
    REASONING_OPTIONS.find((r) => r.value === reasoningOverride) ?? REASONING_OPTIONS[0];
  const selectedPerm =
    AGENT_PERM_MODES.find((p) => p.mode === permMode) ?? AGENT_PERM_MODES[1];

  const timelineContentRef = useRef<HTMLDivElement | null>(null);
  /* Keep the transcript attached to the bottom across layout changes that do
   * not produce a protocol frame (images, disclosures, resizes). When the
   * reader scrolled up, preserve the visible anchor (e.g. history prepends). */
  useEffect(() => {
    const viewport = transcriptRef.current;
    const content = timelineContentRef.current;
    if (!viewport || !content) return;
    return observeTranscriptResize(viewport, content, onScrollAtBottomChange);
  }, [transcriptRef, onScrollAtBottomChange]);

  const copyMessageLink = (messageId: string | number) => {
    if (!activeThread) return;
    void copyText(agentMessageUrl(activeThread.id, messageId))
      .then(() => appToast.success('已复制消息链接'))
      .catch(() => appToast.error('复制消息链接失败'));
  };

  const currentTool = liveTurn?.tools.find((tool) => !tool.done)?.name ?? null;
  /* Context-window ring uses the latest turn's input-token snapshot, like
   * rdev's turnUsage (thread totals accumulate across turns and overstate
   * the current context). */
  let lastTurnUsage: TurnItem['usage'] | null = liveTurn?.usage ?? null;
  if (!lastTurnUsage) {
    for (let i = transcript.length - 1; i >= 0; i--) {
      const entry = transcript[i];
      if (entry.kind === 'turn' && entry.turn.usage) {
        lastTurnUsage = entry.turn.usage;
        break;
      }
    }
  }

  return (
    <section className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      {/* Slim header (bb ThreadHeader) */}
      <header className="flex h-12 shrink-0 items-center gap-x-2 border-b border-border-seam px-3 text-xs text-muted-foreground select-none">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              kind="quiet"
              size="icon"
              aria-label={sidebarOpen ? '收起对话列表' : '展开对话列表'}
              aria-expanded={sidebarOpen}
              onClick={onToggleSidebar}
              className="shrink-0"
            >
              <Icon name="panelLeft" size={15} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{sidebarOpen ? '收起对话列表' : '展开对话列表'}</TooltipContent>
        </Tooltip>

        <span
          title={serviceEnabled ? '智能体服务可用' : '智能体服务不可用'}
          className={cn(
            'size-2 shrink-0 rounded-full',
            serviceEnabled ? 'bg-success' : 'bg-destructive',
          )}
        />
        {streaming && (
          <span className="shrink-0 truncate text-xs text-muted-foreground">
            <WorkingStatusLabel
              streaming={streaming}
              paused={paused}
              compacting={compacting}
              reconnecting={reconnecting}
              currentTool={currentTool}
              startedAt={liveTurn?.time}
            />
          </span>
        )}
        <span
          title={activeThread?.title || '新对话'}
          className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
        >
          {activeThread?.title || '新对话'}
        </span>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <HistorySearch
            threadId={activeThread?.id ?? null}
            onSelectHit={onSelectHistoryHit}
            t={agentT}
            triggerVariant="icon"
          />
          {/* rdev header device scope pill (Veynode crisp chip) */}
          <button
            type="button"
            onClick={onOpenDevicePicker}
            title={selectedDeviceLabel}
            className="hidden h-7 max-w-[210px] cursor-pointer items-center gap-1.5 rounded-full border border-border-seam bg-card px-2.5 text-xs font-medium text-foreground shadow-2xs transition-colors hover:border-primary/40 hover:bg-primary/[0.04] sm:inline-flex"
          >
            {effectivePanelDevice ? (
              <OsIcon osName={effectivePanelDevice.osName} className="size-3.5 shrink-0" />
            ) : (
              <Icon name="device" className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate">{selectedDeviceLabel}</span>
            <Icon name="plus" className="size-3 shrink-0 text-muted-foreground" />
          </button>

          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button kind="quiet" size="icon" aria-label="会话操作" className="shrink-0">
                <Icon name="more" size={15} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={!activeThread} onSelect={onRefreshThread}>
                <Icon name="refresh" className="size-4" />
                刷新会话
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!activeThread || streaming || compacting}
                onSelect={onCompactThread}
              >
                <Icon name="sort" className="size-4" />
                {compacting ? '正在压缩...' : '压缩上下文'}
              </DropdownMenuItem>
              {onRecoverHistory && (
                <DropdownMenuItem
                  disabled={!activeThread || streaming}
                  onSelect={onRecoverHistory}
                >
                  <Icon name="refresh" className="size-4" />
                  恢复压缩前历史
                </DropdownMenuItem>
              )}
              {onResetThread && (
                <DropdownMenuItem
                  disabled={!activeThread || streaming}
                  onSelect={onResetThread}
                >
                  <Icon name="delete" className="size-4" />
                  重置上下文
                </DropdownMenuItem>
              )}
              <DropdownMenuItem disabled={!activeThread} onSelect={onRenameActiveThread}>
                <Icon name="edit" className="size-4" />
                重命名
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={!activeThread}
                onSelect={onDeleteActiveThread}
              >
                <Icon name="delete" className="size-4" />
                删除会话
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                kind="quiet"
                size="icon"
                aria-label="切换右侧面板"
                aria-pressed={rightPanelOpen}
                onClick={onToggleRightPanel}
                className="shrink-0"
              >
                <Icon name="panelRight" size={15} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{rightPanelOpen ? '隐藏右侧面板' : '显示右侧面板'}</TooltipContent>
          </Tooltip>
        </div>
      </header>

      {topBanner}
      {connectionError && <AgentConnectionError message={connectionError} t={agentT} />}

      {/* Transcript (bb ConversationTimeline) */}
      <div
        ref={transcriptRef}
        className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
      >
        <div ref={timelineContentRef}>
        <ConversationTimeline className="mx-auto w-full max-w-[760px] px-4 pt-3 pb-3">
          {hasMoreHistory && (
            <div className="flex justify-center py-1">
              <Button
                kind="quiet"
                className="h-7 px-2.5 text-xs"
                disabled={loadingHistory}
                onClick={onLoadEarlier}
              >
                {loadingHistory ? '正在加载…' : agentT('agent.loadEarlierMessages')}
              </Button>
            </div>
          )}
          {transcript.length === 0 && !liveUserMsg && !liveTurn && (
            <div className="mx-auto flex max-w-[560px] flex-col items-center px-2 py-10 text-center">
              <div className="flex size-11 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary shadow-2xs">
                <Icon name="brain" size={22} />
              </div>
              <h3 className="mt-3 text-base font-semibold tracking-tight text-foreground">
                AuroraOps 运维智能体
              </h3>
              <p className="mt-1 max-w-[400px] text-xs leading-relaxed text-muted-foreground">
                选择目标受管终端后，输入排查或运维任务即可开始执行，也可以输入 / 调用快捷命令。
              </p>
              <div className="mt-5 grid w-full gap-2.5 sm:grid-cols-2">
                {PROMPT_STARTERS.map((prompt) => (
                  <button
                    key={prompt.label}
                    type="button"
                    onClick={() => {
                      onInputChange(prompt.label);
                      composerRef.current?.focus();
                    }}
                    className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border-seam bg-surface-raised-solid p-3 text-left transition-colors hover:border-primary/35 hover:bg-primary/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                  >
                    <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Icon name={prompt.icon} size={13} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-medium text-foreground">
                        {prompt.label}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-relaxed text-muted-foreground">
                        {prompt.desc}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {transcript.map((entry) =>
            entry.kind === 'user' ? (
              <div
                key={`u-${entry.id}`}
                id={`agent-msg-${entry.id}`}
                data-thread-message={`u-${entry.id}`}
                className="group/message ml-auto flex w-fit max-w-[75%] flex-col items-end"
              >
                <div className="max-w-full rounded-2xl rounded-tr-sm border border-primary/15 bg-primary/[0.07] px-4 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground">
                  {entry.text}
                </div>
                <MessageActionBar
                  align="end"
                  text={entry.text}
                  timestamp={entry.createdAt ? new Date(entry.createdAt).getTime() : undefined}
                  copied={copiedUserId === entry.id}
                  onCopy={(txt) => {
                    void copyText(txt).then(() => onCopyUserMessage(entry.id, txt));
                  }}
                  onAddToChat={onAddToChat}
                  onFork={onForkMessage ? () => onForkMessage(String(entry.id)) : undefined}
                  onEditFork={
                    onEditForkMessage
                      ? () => onEditForkMessage(String(entry.id), entry.text)
                      : undefined
                  }
                  onCopyLink={activeThread ? () => copyMessageLink(entry.id) : undefined}
                  t={agentT}
                />
              </div>
            ) : (
              <div
                key={`t-${entry.turn.key}`}
                id={entry.turn.messageId ? `agent-msg-${entry.turn.messageId}` : undefined}
                data-thread-message={`t-${entry.turn.key}`}
                className="group/message"
              >
                <TurnView
                  turn={entry.turn}
                  t={agentT}
                  dimmed={entry.turn.key !== lastTurnKey && !streaming}
                  onAddToChat={onAddToChat}
                  onOpenFile={onOpenFile}
                  onFork={
                    onForkMessage && entry.turn.messageId
                      ? () => onForkMessage(entry.turn.messageId!)
                      : undefined
                  }
                  onCopyLink={
                    activeThread && entry.turn.messageId
                      ? () => copyMessageLink(entry.turn.messageId!)
                      : undefined
                  }
                />
              </div>
            ),
          )}

          {liveUserMsg && (
            <div className="group/message ml-auto flex w-fit max-w-[75%] flex-col items-end">
              <div className="max-w-full rounded-2xl rounded-tr-sm border border-primary/15 bg-primary/[0.07] px-4 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground">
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
                onAddToChat={onAddToChat}
                onOpenFile={onOpenFile}
              />
            </div>
          )}
          {subagents.length > 0 && (
            <div className="group/message">
              <ChildTranscript
                runs={subagents}
                onCancel={onCancelSubagent}
                onSteer={onSteerSubagent}
              />
            </div>
          )}

          {streaming &&
            approvals.length === 0 &&
            asks.length === 0 &&
            !liveTurn?.tools.some((tool) => !tool.done) && (
              <div className="inline-flex items-center gap-2 rounded-full border border-border-seam bg-surface-raised-solid px-3 py-1 text-xs text-muted-foreground" role="status">
                <span className="size-2 shrink-0 animate-pulse rounded-full bg-primary" />
                <span>
                  <WorkingStatusLabel
                    streaming={streaming}
                    paused={paused}
                    compacting={compacting}
                    reconnecting={reconnecting}
                    currentTool={currentTool}
                    startedAt={liveTurn?.time}
                  />
                </span>
              </div>
            )}

          {approvals.map((item) => (
            <ApprovalCard
              key={item.id}
              item={item}
              t={agentT}
              onDecide={(decision) => onApprove(item.id, decision)}
            />
          ))}
          {asks.map((item) => (
            <AskCard
              key={item.id}
              item={item}
              t={agentT}
              onAnswer={(answer) => onAnswerAsk(item.id, answer)}
            />
          ))}

          <div ref={scrollEndRef} />
        </ConversationTimeline>
        </div>
        <ThreadNavigation items={transcript} scrollRef={transcriptRef} t={agentT} />
      </div>

      <ScrollToBottomButton
        visible={!scrollAtBottom}
        active={streaming}
        label="滚动到底部"
        onClick={() => {
          onScrollAtBottomChange(true);
          const el = transcriptRef.current;
          if (el) el.scrollTop = el.scrollHeight;
        }}
      />

      {/* Composer (bb footer: same 760px column and px-4 padding as the transcript) */}
      <footer className="mx-auto w-full max-w-[760px] shrink-0 px-4 pb-2">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
          {todos.length > 0 && <TodoCard todos={todos} t={agentT} />}
          <QueueCards
            items={queue}
            busy={queueBusy}
            onUpdate={onUpdateQueued}
            onRemove={onRemoveQueued}
            onPromote={onPromoteQueued}
            onMove={onMoveQueued}
            t={agentT}
          />

          <div className="relative w-full rounded-2xl border border-border bg-card shadow-[var(--shadow-lift)] transition-[border-color,box-shadow] focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/12">
            {slashOpen && (
              <div
                id="agent-slash-list"
                role="listbox"
                aria-label="斜杠命令"
                className="absolute inset-x-2 bottom-full z-20 mb-1 max-h-[min(20rem,45vh)] overflow-y-auto rounded-lg border border-border bg-surface-raised-solid shadow-[var(--shadow-lift)]"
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
                      onMouseEnter={() => onSlashIndexChange(i)}
                      onClick={() => onAcceptSlash(command)}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-sm transition-colors',
                        i === selectedIndex
                          ? 'bg-state-active text-foreground'
                          : 'text-muted-foreground hover:bg-state-hover',
                      )}
                    >
                      <Icon name={command.icon} className="size-3.5 shrink-0" />
                      <span className="shrink-0 font-medium text-foreground">/{command.name}</span>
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
                        onRemoveImage(i);
                        composerRef.current?.focus({ preventScroll: true });
                      }}
                      className="absolute -right-1 -top-1 z-10 inline-flex size-4 cursor-pointer items-center justify-center rounded-full bg-black/55 text-white transition-colors hover:bg-black/70"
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
              className="max-h-[max(68px,calc(50vh-3rem))] min-h-[68px] w-full resize-none border-0 bg-transparent px-4 pt-3 pb-1 pr-14 text-sm leading-relaxed shadow-none placeholder:font-light placeholder:text-subtle-foreground/70 focus-visible:outline-none focus-visible:ring-0"
              onChange={(e) => onInputChange(e.target.value)}
              onPaste={(e) => {
                if (e.clipboardData?.files?.length) {
                  e.preventDefault();
                  onAttachFiles(e.clipboardData.files);
                }
              }}
              onKeyDown={(e) => {
                const composing = e.nativeEvent.isComposing || e.keyCode === 229;
                if (slashOpen && !composing) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    onSlashIndexChange((slashIndex + 1) % slashFiltered.length);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    onSlashIndexChange(
                      (slashIndex - 1 + slashFiltered.length) % slashFiltered.length,
                    );
                    return;
                  }
                  if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
                    e.preventDefault();
                    onAcceptSlash(slashFiltered[Math.min(slashIndex, slashFiltered.length - 1)]);
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    onSlashDismiss();
                    return;
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey && !composing) {
                  e.preventDefault();
                  onSend();
                }
              }}
            />

            {/* bb ExecutionControls row */}
            <div className="relative flex shrink-0 select-none flex-row flex-wrap items-center gap-3 pb-2 pl-3.5 pr-[13px] pt-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) onAttachFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <div className="flex min-w-9 flex-1 items-center gap-1">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label="选择模型"
                      title={activeThread?.model || modelName || '未配置模型'}
                      className="flex h-8 min-w-0 cursor-pointer items-center gap-1 rounded-md px-1 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                    >
                      <Icon name="cpu" className="size-3.5 shrink-0" />
                      <span className="truncate">{activeThread?.model || modelName || '未配置模型'}</span>
                      <Icon name="down" className="size-3.5 shrink-0 text-subtle-foreground/75" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
                    <DropdownMenuLabel>模型</DropdownMenuLabel>
                    {models.length > 0 ? (
                      models.map((item) => {
                        const current = (activeThread?.model || modelName) === item.id;
                        return (
                          <DropdownMenuItem key={item.id} onSelect={() => onModelChange(item.id)}>
                            <span className="flex min-w-0 flex-1 items-center gap-2">
                              <Icon name="cpu" className="size-3.5 shrink-0" />
                              <span className="truncate" title={item.id}>
                                {item.label || item.id}
                              </span>
                            </span>
                            {current && <Icon name="check" className="size-3.5 shrink-0" />}
                          </DropdownMenuItem>
                        );
                      })
                    ) : (
                      <DropdownMenuItem disabled>
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          <Icon name="cpu" className="size-3.5 shrink-0" />
                          <span className="truncate">{modelName || '未配置模型'}</span>
                        </span>
                        <Icon name="check" className="size-3.5 shrink-0" />
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem asChild>
                      <Link to="/settings/agent" className="flex items-center gap-2">
                        <Icon name="settings" className="size-3.5" />
                        模型与工具配置
                      </Link>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label="推理强度"
                      className="flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs font-normal text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                    >
                      <Icon name="brain" className="size-3.5 shrink-0" />
                      {selectedReasoning.label}
                      <Icon name="down" className="size-3.5 text-subtle-foreground/75" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {REASONING_OPTIONS.map((opt) => (
                      <DropdownMenuItem
                        key={opt.value}
                        onSelect={() => onReasoningChange(opt.value)}
                      >
                        <span className="flex-1">{opt.label}</span>
                        {selectedReasoning.value === opt.value && (
                          <Icon name="check" className="size-3.5 shrink-0" />
                        )}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label="添加图片"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-subtle-foreground/75 transition-colors hover:bg-state-hover hover:text-muted-foreground"
                    >
                      <Icon name="paperclip" className="size-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>添加图片附件</TooltipContent>
                </Tooltip>
              </div>

              <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
                {streaming && input.trim() && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button kind="quiet" size="icon" aria-label="发送引导" onClick={onSend}>
                        <Icon name="zap" size={15} />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>发送引导 · Enter</TooltipContent>
                  </Tooltip>
                )}
                {streaming ? (
                  <>
                    {onTogglePause && (
                      <Button
                        kind="secondary"
                        className="h-7 px-2.5 text-xs"
                        aria-label={paused ? '继续执行' : '暂停执行'}
                        aria-pressed={paused}
                        onClick={onTogglePause}
                      >
                        {paused ? '继续' : '暂停'}
                      </Button>
                    )}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button kind="secondary" size="icon" aria-label="停止" onClick={onStop}>
                          <Icon name="square" size={13} />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>停止 · Esc</TooltipContent>
                    </Tooltip>
                  </>
                ) : (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        kind="primary"
                        size="icon"
                        aria-label="发送"
                        onClick={onSend}
                        disabled={!input.trim() && images.length === 0}
                      >
                        <Icon name="cornerDownLeft" size={15} />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>发送 · Enter</TooltipContent>
                  </Tooltip>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* bb ThreadEnvironmentSummary footer strip */}
          <div className="mt-1 flex min-h-6 max-h-6 select-none items-center justify-between gap-2 overflow-hidden pl-[15px] pr-3.5 max-md:mt-0 max-md:min-h-11 max-md:max-h-11">
            <button
              type="button"
              aria-label="选择目标设备"
              title={selectedDeviceLabel}
              onClick={onOpenDevicePicker}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 overflow-hidden rounded text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              {effectivePanelDevice ? (
                <OsIcon osName={effectivePanelDevice.osName} className="size-4 shrink-0" />
              ) : (
                <Icon name="device" className="size-4 shrink-0" />
              )}
              <span className="min-w-0 truncate">{selectedDeviceLabel}</span>
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  serviceEnabled ? 'bg-success' : 'bg-destructive',
                )}
              />
            </button>

            <span className="flex shrink-0 items-center gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="下次执行权限模式"
                    title="新执行轮次的工具审批策略"
                    className={cn(
                      'flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1 text-xs transition-colors',
                      permMode === 'auto'
                        ? 'text-warning-text hover:text-warning-text data-[state=open]:text-warning-text'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <Icon name={selectedPerm.icon} className="size-3.5" />
                    {selectedPerm.label}
                    <Icon name="down" className="size-3.5 text-subtle-foreground/75" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {AGENT_PERM_MODES.map((p, i) => (
                    <Fragment key={p.mode}>
                      {i > 0 && <DropdownMenuSeparator />}
                      <DropdownMenuItem onSelect={() => onPermModeChange(p.mode)}>
                        <span
                          className={cn(
                            'flex min-w-0 flex-1 items-start gap-2',
                            p.mode === 'auto' && 'text-warning-text',
                          )}
                        >
                          <Icon name={p.icon} className="size-4 shrink-0" />
                          <span className="min-w-0 flex-1">
                            <span className="block">{p.label}</span>
                            <span className="block text-2xs text-muted-foreground">{p.hint}</span>
                          </span>
                        </span>
                        {permMode === p.mode && <Icon name="check" className="size-4 shrink-0" />}
                      </DropdownMenuItem>
                    </Fragment>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>

              {(lastTurnUsage?.inputTokens ?? 0) > 0 && (
                <ContextWindowIndicator
                  used={lastTurnUsage?.inputTokens ?? 0}
                  contextWindow={128_000}
                  t={agentT}
                  onCompact={onCompactThread}
                  busy={compacting || streaming}
                />
              )}
            </span>
          </div>
      </footer>
    </section>
  );
}
