/* Adapted from rdev/web/ui/components/agent/chat-pane.tsx (get-bb/bb ChatPaneView + ComposerBox). */
import { Fragment, type RefObject } from 'react';
import type { AgentImageAttachment, AgentPermMode, AgentThread } from '../../../api/agent';
import type { DeviceRow } from '../../../api/contracts';
import { ConversationTimeline } from '../../../components/bb/conversation';
import { OsIcon } from '../../../components/bb/os-icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../components/bb/tooltip';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
import { MessageActionBar } from './message-action-bar';
import { ScrollToBottomButton } from './scroll-to-bottom-button';
import type { ExecutableSlashCommand } from './slash-command';
import { TodoCard } from './todo-card';
import { TurnView } from './turn-view';
import type { ApprovalItem, AskItem, TodoItem, TurnItem } from './types';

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

const PROMPT_STARTERS: Array<{ prompt: string; icon: IconName; hint: string }> = [
  { prompt: '检查设备运行状态', icon: 'activity', hint: '在线状态、CPU/内存负载与异常进程' },
  { prompt: '分析近期异常日志', icon: 'search', hint: '排查系统错误与关键服务告警' },
  { prompt: '查看硬件与系统信息', icon: 'cpu', hint: '型号、系统版本、网络与资产配置' },
  { prompt: '检查磁盘空间使用情况', icon: 'disk', hint: '识别高占用分区与可清理目录' },
];

export interface AgentChatPaneProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  rightPanelOpen: boolean;
  onToggleRightPanel: () => void;

  serviceEnabled: boolean;
  modelName: string;
  activeThread: AgentThread | null;
  streaming: boolean;
  reconnecting: boolean;
  compacting: boolean;

  transcript: AgentDisplayEntry[];
  lastTurnKey: number | null;
  liveUserMsg: string | null;
  liveTurn: TurnItem | null;
  approvals: ApprovalItem[];
  asks: AskItem[];
  todos: TodoItem[];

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
  onRefreshThread: () => void;
  onCompactThread: () => void;
  onRenameActiveThread: () => void;
  onDeleteActiveThread: () => void;
}

export function AgentChatPane({
  sidebarOpen,
  onToggleSidebar,
  rightPanelOpen,
  onToggleRightPanel,
  serviceEnabled,
  modelName,
  activeThread,
  streaming,
  reconnecting,
  compacting,
  transcript,
  lastTurnKey,
  liveUserMsg,
  liveTurn,
  approvals,
  asks,
  todos,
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
  onRefreshThread,
  onCompactThread,
  onRenameActiveThread,
  onDeleteActiveThread,
}: AgentChatPaneProps) {
  const selectedReasoning =
    REASONING_OPTIONS.find((r) => r.value === reasoningOverride) ?? REASONING_OPTIONS[0];
  const selectedPerm =
    AGENT_PERM_MODES.find((p) => p.mode === permMode) ?? AGENT_PERM_MODES[1];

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
          <span className="shrink-0 text-xs text-muted-foreground">
            {reconnecting ? '正在恢复连接' : '执行中'}
          </span>
        )}
        <span
          title={activeThread?.title || '新对话'}
          className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
        >
          {activeThread?.title || '新对话'}
        </span>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <DropdownMenu>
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

      {/* Transcript (bb ConversationTimeline) */}
      <div
        ref={transcriptRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          onScrollAtBottomChange(el.scrollHeight - el.scrollTop - el.clientHeight < 96);
        }}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
      >
        <ConversationTimeline className="mx-auto w-full max-w-[760px] px-4 pt-4 pb-4">
          {transcript.length === 0 && !liveUserMsg && !liveTurn && (
            <div className="mx-auto flex w-full max-w-xl flex-col items-center px-2 py-14 text-center">
              <h2 className="text-xl font-semibold tracking-tight text-foreground">
                今天需要处理什么？
              </h2>
              <p className="mt-1.5 text-sm text-muted-foreground">
                选择目标设备后，描述希望智能体协助完成的运维任务。
              </p>
              <div className="mt-6 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
                {PROMPT_STARTERS.map((item) => (
                  <button
                    key={item.prompt}
                    type="button"
                    className="group flex items-start gap-2.5 rounded-xl border border-border-seam bg-card px-3.5 py-3 text-left transition-colors hover:border-border hover:bg-state-hover"
                    onClick={() => {
                      onInputChange(item.prompt);
                      composerRef.current?.focus();
                    }}
                  >
                    <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-recessed text-muted-foreground transition-colors group-hover:text-foreground">
                      <Icon name={item.icon} className="size-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-foreground">
                        {item.prompt}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                        {item.hint}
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
                className="group/message ml-auto flex w-fit max-w-[72%] flex-col items-end"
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
                    void copyText(txt).then(() => onCopyUserMessage(entry.id, txt));
                  }}
                  onAddToChat={onAddToChat}
                  t={agentT}
                />
              </div>
            ) : (
              <div key={`t-${entry.turn.key}`} className="group/message">
                <TurnView
                  turn={entry.turn}
                  t={agentT}
                  dimmed={entry.turn.key !== lastTurnKey && !streaming}
                  onAddToChat={onAddToChat}
                />
              </div>
            ),
          )}

          {liveUserMsg && (
            <div className="group/message ml-auto flex w-fit max-w-[72%] flex-col items-end">
              <div className="max-w-full rounded-xl border border-border-seam bg-surface-recessed px-4 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground">
                {liveUserMsg}
              </div>
            </div>
          )}

          {liveTurn && (
            <div className="group/message">
              <TurnView turn={liveTurn} t={agentT} active onAddToChat={onAddToChat} />
            </div>
          )}

          {streaming &&
            approvals.length === 0 &&
            asks.length === 0 &&
            !liveTurn?.tools.some((tool) => !tool.done) && (
              <div className="text-xs text-muted-foreground" role="status">
                {reconnecting ? '正在恢复执行连接' : '正在执行'}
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

      {/* Composer (bb ComposerBox + ExecutionControls + ThreadEnvironmentSummary) */}
      <footer className="shrink-0 px-3 pb-2.5 sm:px-4">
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
              className="max-h-[max(68px,calc(50dvh-3rem))] min-h-[68px] w-full resize-none border-0 bg-transparent px-4 pt-3 pb-1 pr-14 text-sm leading-relaxed shadow-none placeholder:font-light placeholder:text-subtle-foreground/70 focus-visible:ring-0"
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
                <span className="flex h-8 min-w-0 items-center gap-1 px-1 text-xs text-muted-foreground">
                  <Icon name="cpu" className="size-3.5 shrink-0" />
                  <span className="truncate">{modelName || '未配置模型'}</span>
                </span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label="推理强度"
                      className="flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs font-normal text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                    >
                      <Icon name="brain" className="size-3.5 shrink-0" />
                      {selectedReasoning.label}
                      <Icon name="chevronDown" className="size-3.5 text-subtle-foreground/75" />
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
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button kind="secondary" size="icon" aria-label="停止" onClick={onStop}>
                        <Icon name="square" size={13} />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>停止 · Esc</TooltipContent>
                  </Tooltip>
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
                    <Icon name="chevronDown" className="size-3.5 text-subtle-foreground/75" />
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

              {activeThread &&
                (activeThread.inputTokens > 0 || activeThread.outputTokens > 0) && (
                  <button
                    type="button"
                    disabled={compacting || streaming}
                    onClick={onCompactThread}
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
  );
}
