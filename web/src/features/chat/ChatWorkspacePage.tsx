import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { DeviceRow } from '../../api/contracts';
import { getDevice } from '../../api/operations';
import { ConfirmDialog } from '../../components/patterns';
import {
  ComposerFrame,
  DayDivider,
  DropZoneOverlay,
  ScrollToBottomButton,
  useAutoStickScroll,
  useComposerTextDraft,
} from '../../components/patterns/conversation';
import {
  DeviceIdentityHeader,
  DockableDevicePanel,
  PaneHeader,
  SplitWorkspace,
  useResizableSplit,
  type DevicePanelTab,
} from '../../components/patterns/workspace';
import { Markdown } from '../../components/rich/markdown';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Empty,
  Feedback,
  Icon,
  PendingRows,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  appToast,
  cn,
} from '../../components/ui';
import { dayKey, formatBytes, formatClock, formatDayLabel } from '../../lib/format';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { DeviceRail, useDeviceRailGroups } from '../../components/patterns/device-rail';
import { AttachmentBubble } from './AttachmentBubble';
import { BroadcastNoticeDialog } from './BroadcastNoticeDialog';
import { SupportRequestCard } from './SupportRequestCard';
import {
  clearChatConversation,
  handleSupportAction,
  listConversations,
  listMessages,
  markChatRead,
  openChatWS,
  sendChatMessage,
  uploadChatAttachment,
  type ChatMessage,
  type ConversationSummary,
} from './api';

/** Consecutive messages from the same sender within 5 minutes share one meta line. */
function isContinuation(prev: ChatMessage | undefined, cur: ChatMessage) {
  if (!prev || prev.msgType === 'support_request' || cur.msgType === 'support_request') return false;
  if (prev.senderType !== cur.senderType || prev.senderName !== cur.senderName) return false;
  if (dayKey(prev.createdAt) !== dayKey(cur.createdAt)) return false;
  const gap = new Date(cur.createdAt ?? 0).getTime() - new Date(prev.createdAt ?? 0).getTime();
  return gap >= 0 && gap < 5 * 60_000 && cur.level === prev.level;
}

function levelBadge(level: ChatMessage['level']) {
  if (level === 'urgent') return <Badge tone="destructive">紧急</Badge>;
  if (level === 'warning') return <Badge tone="warning">警告</Badge>;
  return null;
}

function ConversationDetails({ conversation }: { conversation: ConversationSummary }) {
  const { lastMessage, pendingSupportCount, unreadCount } = conversation;
  let preview = '暂无消息记录';
  if (lastMessage?.msgType === 'support_request') {
    preview = `[远程协助] ${lastMessage.content || '请求接入'}`;
  } else if (lastMessage?.attachment) {
    const { isImage, fileName } = lastMessage.attachment;
    preview = `[${isImage ? '图片' : '文件'}] ${fileName}`;
  } else if (lastMessage) {
    preview = lastMessage.content;
  }

  return (
    <>
      <span className="flex min-w-0 items-center justify-between gap-1 text-[11px] font-normal text-muted-foreground">
        <span className="truncate" title={preview}>
          {preview}
        </span>
        {lastMessage && (
          <time className="shrink-0 text-[10px]" dateTime={lastMessage.createdAt}>
            {formatClock(lastMessage.createdAt)}
          </time>
        )}
      </span>
      {(pendingSupportCount > 0 || unreadCount > 0) && (
        <span className="mt-0.5 flex flex-wrap gap-1">
          {pendingSupportCount > 0 && (
            <Badge tone="destructive" className="px-1 py-0 text-[10px]">
              协助 {pendingSupportCount}
            </Badge>
          )}
          {unreadCount > 0 && (
            <span
              aria-label={`未读 ${unreadCount}`}
              className="inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground"
            >
              {unreadCount}
            </span>
          )}
        </span>
      )}
    </>
  );
}

export function ChatWorkspacePage() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const deviceIdParam = searchParams.get('deviceId') ?? '';
  const selectedDeviceId =
    /^[1-9][0-9]*$/.test(deviceIdParam) && Number.isSafeInteger(Number(deviceIdParam))
      ? Number(deviceIdParam)
      : 0;
  const { refresh: refreshGroups, ...railGroups } = useDeviceRailGroups();
  const draftKey = selectedDeviceId > 0 ? `chat:${selectedDeviceId}` : 'chat:new';
  const [draft, setDraft] = useComposerTextDraft(draftKey);
  const [level, setLevel] = useState<'info' | 'warning' | 'urgent'>('info');
  const [requireAck, setRequireAck] = useState(false);
  const [stagedFile, setStagedFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  );
  const [rightOpen, setRightOpen] = useState(false);
  const [rightTab, setRightTab] = useState<DevicePanelTab>('desktop');
  const [rightFull, setRightFull] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const listBottomRef = useRef<HTMLDivElement>(null);
  const chatStageRef = useRef<HTMLDivElement>(null);

  const {
    containerRef: msgsScrollRef,
    showScrollToBottom,
    handleScroll: updateAtBottom,
    scrollToBottom: stickBottom,
  } = useAutoStickScroll({ thresholdPx: 48 });

  const { sizePct: rightWidthPct, startResize: startResizeRightPanel } = useResizableSplit({
    containerRef: chatStageRef,
    initialPct: 46,
    minPct: 28,
    maxPct: 72,
    dock: 'right',
  });

  const scrollToBottom = useCallback(() => {
    listBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    stickBottom('smooth');
  }, [stickBottom]);

  const convsQuery = useQuery({
    queryKey: ['ops-chat-conversations'],
    queryFn: () => listConversations(token),
    enabled: Boolean(token),
  });

  const conversations = useMemo(() => convsQuery.data?.list ?? [], [convsQuery.data]);

  const conversationsById = useMemo(
    () => new Map(conversations.map((conversation) => [conversation.deviceId, conversation])),
    [conversations],
  );
  const devices = useMemo(
    () =>
      conversations.map((conversation) => ({
        id: conversation.deviceId,
        name: conversation.deviceName,
        hostname: conversation.hostname,
        ip: conversation.ip,
        osName: conversation.osName,
        locationId: conversation.locationId,
        departmentId: conversation.departmentId,
        online: conversation.online,
      })),
    [conversations],
  );
  const activeConv = conversationsById.get(selectedDeviceId);

  function selectDevice(deviceId: string) {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (deviceId) next.set('deviceId', deviceId);
      else next.delete('deviceId');
      return next;
    });
  }

  const msgsQuery = useQuery({
    queryKey: ['ops-chat-messages', selectedDeviceId],
    queryFn: () => listMessages(token, selectedDeviceId),
    enabled: Boolean(token && activeConv),
  });

  const deviceDetailQuery = useQuery({
    queryKey: ['device', session?.id, selectedDeviceId],
    queryFn: ({ signal }) => getDevice(token, String(selectedDeviceId), signal),
    enabled: Boolean(token && selectedDeviceId > 0 && rightOpen),
  });

  const rightPanelDevices = useMemo<DeviceRow[]>(
    () =>
      conversations.map((c) => ({
        id: c.deviceId,
        name: c.deviceName,
        hostname: c.hostname,
        ip: c.ip,
        osName: c.osName,
        locationId: c.locationId,
        departmentId: c.departmentId,
        online: c.online,
        status: c.online ? 1 : 2,
      })) as DeviceRow[],
    [conversations],
  );

  const activeDeviceRow = useMemo(
    () => rightPanelDevices.find((d) => d.id === selectedDeviceId) ?? null,
    [rightPanelDevices, selectedDeviceId],
  );

  const openRightTab = useCallback((tab: DevicePanelTab) => {
    setRightTab(tab);
    setRightOpen(true);
  }, []);

  const messages = useMemo(() => msgsQuery.data?.list ?? [], [msgsQuery.data]);

  useEffect(() => {
    if (selectedDeviceId > 0 && token && (activeConv?.unreadCount ?? 0) > 0) {
      void markChatRead(token, selectedDeviceId).then(() => {
        void queryClient.invalidateQueries({ queryKey: ['ops-chat-conversations'] });
      });
    }
  }, [activeConv?.unreadCount, queryClient, selectedDeviceId, token]);

  useEffect(() => {
    listBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    stickBottom('auto');
  }, [messages.length, selectedDeviceId, stickBottom]);

  const selectedDeviceIdRef = useRef(selectedDeviceId);
  selectedDeviceIdRef.current = selectedDeviceId;

  // Live WS subscription keeps active thread & conversation list synchronized without
  // tearing down the socket whenever the user switches devices.
  useEffect(() => {
    if (!token) return;
    return openChatWS(token, (ev) => {
      if (ev.type === 'ready') return;
      void queryClient.invalidateQueries({ queryKey: ['ops-chat-conversations'] });
      if (ev.deviceId && ev.deviceId === selectedDeviceIdRef.current) {
        void queryClient.invalidateQueries({ queryKey: ['ops-chat-messages', ev.deviceId] });
      }
    });
  }, [queryClient, token]);

  // Guard against stuck drag overlays if drag is cancelled outside the chat pane.
  useEffect(() => {
    if (!dragging) return;
    const reset = () => setDragging(false);
    window.addEventListener('dragend', reset);
    window.addEventListener('drop', reset);
    return () => {
      window.removeEventListener('dragend', reset);
      window.removeEventListener('drop', reset);
    };
  }, [dragging]);

  const stageFile = useCallback((file: File | null) => {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      appToast.warning('单个附件不能超过 20 MB');
      return;
    }
    setStagedFile(file);
  }, []);

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) stageFile(file);
  }

  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) {
          e.preventDefault();
          stageFile(f);
          appToast.message(
            `已粘贴剪贴板${f.type.startsWith('image/') ? '图片' : '文件'}: ${f.name || 'image.png'}`,
          );
          return;
        }
      }
    }
  }

  async function handleSend() {
    if (!token || !selectedDeviceId || sending) return;
    if (!draft.trim() && !stagedFile) return;
    setSending(true);
    try {
      let attachmentId = 0;
      if (stagedFile) {
        const uploaded = await uploadChatAttachment(token, selectedDeviceId, stagedFile);
        attachmentId = uploaded.id;
      }
      await sendChatMessage(token, {
        deviceId: selectedDeviceId,
        content: draft.trim(),
        level,
        requireAck,
        attachmentId,
      });
      setDraft('');
      setStagedFile(null);
      setRequireAck(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ops-chat-messages', selectedDeviceId] }),
        queryClient.invalidateQueries({ queryKey: ['ops-chat-conversations'] }),
      ]);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  }

  async function handleSupport(msg: ChatMessage, action: 'accept' | 'reject' | 'complete') {
    if (!token) return;
    try {
      await handleSupportAction(token, {
        deviceId: msg.deviceId,
        messageId: msg.id,
        action,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ops-chat-messages', msg.deviceId] }),
        queryClient.invalidateQueries({ queryKey: ['ops-chat-conversations'] }),
      ]);
      if (action === 'accept') {
        appToast.success('已接受远程协助申请，正在接入…');
        const tab: DevicePanelTab = msg.supportKind === 'terminal' ? 'terminal' : 'desktop';
        if (msg.deviceId === selectedDeviceId) {
          openRightTab(tab);
        } else {
          navigate(`/ops/${tab}?deviceId=${msg.deviceId}`);
        }
      } else if (action === 'reject') {
        appToast.message('已婉拒该远程协助申请');
      }
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '处理协助申请失败');
    }
  }

  async function handleClear() {
    if (!token || !selectedDeviceId) return;
    try {
      await clearChatConversation(token, selectedDeviceId);
      setClearOpen(false);
      appToast.success('已清空该设备服务端会话记录');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ops-chat-messages', selectedDeviceId] }),
        queryClient.invalidateQueries({ queryKey: ['ops-chat-conversations'] }),
      ]);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '清空失败');
    }
  }

  async function requestBrowserNotify() {
    if (typeof Notification === 'undefined') return;
    const res = await Notification.requestPermission();
    setNotifPerm(res);
    if (res === 'granted') {
      appToast.success('已开启系统桌面通知提醒');
    }
  }

  const { canRoute } = useAccess();
  const canDesktop = canRoute('deviceDesktop');
  const canTerminal = canRoute('deviceTerminal');

  const panelShortcuts: {
    tab: DevicePanelTab;
    icon: 'device' | 'terminal' | 'folder' | 'activity';
    label: string;
  }[] = [
    ...(canDesktop ? [{ tab: 'desktop' as const, icon: 'device' as const, label: '远程桌面' }] : []),
    ...(canTerminal
      ? [{ tab: 'terminal' as const, icon: 'terminal' as const, label: '远程终端' }]
      : []),
    { tab: 'files', icon: 'folder', label: '文件管理' },
    { tab: 'telemetry', icon: 'activity', label: '性能监控' },
  ];

  return (
    <SplitWorkspace
      fillViewport
      rail={
        <DeviceRail
          {...railGroups}
          allowDrag={false}
          devices={devices}
          selectedId={activeConv ? String(selectedDeviceId) : ''}
          onSelect={selectDevice}
          loading={convsQuery.isPending}
          error={
            convsQuery.isError
              ? convsQuery.error instanceof Error
                ? convsQuery.error.message
                : '无法加载会话列表'
              : null
          }
          onRefresh={() => {
            void convsQuery.refetch();
            refreshGroups();
          }}
          className={cn(
            'h-full w-full md:w-[var(--ao-rail-width)] md:shrink-0',
            activeConv && 'hidden md:flex',
          )}
          actions={
            <Button
              kind="quiet"
              size="icon"
              className="size-7 shrink-0"
              aria-label="批量通知"
              title="批量通知"
              onClick={() => setBroadcastOpen(true)}
            >
              <Icon name="bell" size={14} />
            </Button>
          }
          renderDetails={(device) => {
            const conversation = conversationsById.get(device.id);
            return conversation && <ConversationDetails conversation={conversation} />;
          }}
        />
      }
    >
      {/* Center + Dockable Device Panel */}
      <div ref={chatStageRef} className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
        <Card
          className={cn(
            'relative h-full min-w-0 flex-1 flex-col overflow-hidden rounded-[var(--ao-radius-pane)]',
            rightOpen && rightFull ? 'hidden' : activeConv ? 'flex' : 'hidden md:flex',
          )}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setDragging(false);
            }
          }}
          onDrop={handleDrop}
        >
          <DropZoneOverlay visible={dragging} label="松开即可添加图片或文件到发送区" />

          {!activeConv ? (
            <div className="flex flex-1 items-center justify-center p-8">
              <Empty
                title="请选择一台设备"
                text="每台受管设备拥有独立的协助与消息会话，支持发送文字、图片、文件及处理远程协助申请。"
              />
            </div>
          ) : (
            <>
              <PaneHeader
                left={
                  <DeviceIdentityHeader
                    name={activeConv.deviceName}
                    osName={activeConv.osName}
                    online={activeConv.online}
                    offlineLabel="离线（排队补发）"
                    subtitle={activeConv.ip || activeConv.hostname}
                    onBack={() => selectDevice('')}
                    backLabel="返回会话列表"
                  />
                }
                right={
                  <>
                    {notifPerm === 'default' && (
                      <Button
                        kind="quiet"
                        className="h-7 px-2 text-xs"
                        onClick={() => void requestBrowserNotify()}
                      >
                        <Icon name="bell" size={13} />
                        开启系统通知
                      </Button>
                    )}
                    {!rightOpen && (
                      <div className="flex items-center gap-0.5 rounded-lg border border-border-seam bg-surface-recessed/60 p-0.5">
                        {panelShortcuts.map((x) => (
                          <Tooltip key={x.tab} label={`在右侧打开${x.label}`}>
                            <Button
                              kind="quiet"
                              size="icon"
                              className="size-7"
                              aria-label={x.label}
                              onClick={() => openRightTab(x.tab)}
                            >
                              <Icon name={x.icon} size={14} />
                            </Button>
                          </Tooltip>
                        ))}
                      </div>
                    )}
                    <Tooltip label={rightOpen ? '收起设备面板' : '展开设备面板'}>
                      <Button
                        kind={rightOpen ? 'secondary' : 'quiet'}
                        size="icon"
                        className="size-7"
                        aria-label={rightOpen ? '收起设备面板' : '展开设备面板'}
                        aria-pressed={rightOpen}
                        onClick={() => setRightOpen((v) => !v)}
                      >
                        <Icon name="columns" size={14} />
                      </Button>
                    </Tooltip>
                    <Tooltip label="清空会话记录">
                      <Button
                        kind="quiet"
                        size="icon"
                        className="size-7 text-muted-foreground hover:text-destructive"
                        aria-label="清空会话"
                        onClick={() => setClearOpen(true)}
                      >
                        <Icon name="delete" size={14} />
                      </Button>
                    </Tooltip>
                  </>
                }
              />

              {/* Messages */}
              <div
                ref={msgsScrollRef}
                onScroll={updateAtBottom}
                className="ao-pane-stream min-h-0 flex-1 overflow-y-auto bg-surface-recessed/25"
              >
                {msgsQuery.isPending ? (
                  <PendingRows label="正在加载消息记录…" />
                ) : msgsQuery.isError ? (
                  <Feedback title="无法加载消息记录" retry={() => void msgsQuery.refetch()}>
                    {msgsQuery.error instanceof Error
                      ? msgsQuery.error.message
                      : '请求失败，请稍后重试。'}
                  </Feedback>
                ) : messages.length === 0 ? (
                  <div className="py-16 text-center text-xs text-muted-foreground">
                    会话记录为空。可在下方输入通知、拖拽文件或粘贴截图发送给该设备。
                  </div>
                ) : (
                  messages.map((m, idx) => {
                    const isAdmin = m.senderType === 'admin';
                    const prev = messages[idx - 1];
                    const newDay = dayKey(prev?.createdAt) !== dayKey(m.createdAt);
                    const cont = !newDay && isContinuation(prev, m);
                    return (
                      <div key={m.id}>
                        {newDay && (
                          <DayDivider label={formatDayLabel(m.createdAt)} className="first:mt-0" />
                        )}
                        <div
                          className={cn(
                            'flex flex-col',
                            isAdmin ? 'items-end' : 'items-start',
                            cont ? 'mt-1' : 'mt-3.5',
                          )}
                        >
                          {!cont && (
                            <div className="mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <span>
                                {m.senderName || (isAdmin ? '管理员' : activeConv.deviceName)}
                              </span>
                              <span>·</span>
                              <span>{formatClock(m.createdAt)}</span>
                              {levelBadge(m.level)}
                              {isAdmin && (
                                <span>
                                  {m.deliveryState === 'acked'
                                    ? '· 已确认'
                                    : m.deliveryState === 'delivered'
                                      ? '· 已送达'
                                      : '· 排队中'}
                                </span>
                              )}
                            </div>
                          )}

                          {m.msgType === 'support_request' ? (
                            <SupportRequestCard
                              message={m}
                              onAction={(msg, action) => void handleSupport(msg, action)}
                            />
                          ) : (
                            <div
                              className={cn(
                                'max-w-[75%] rounded-2xl px-3.5 py-2.5 text-xs shadow-xs',
                                isAdmin
                                  ? 'bg-primary text-primary-foreground'
                                  : 'border border-border-seam bg-card text-foreground',
                              )}
                            >
                              {m.content && (
                                <Markdown
                                  text={m.content}
                                  className={cn(
                                    'text-xs leading-relaxed',
                                    isAdmin && 'text-primary-foreground',
                                  )}
                                />
                              )}
                              {m.attachment && <AttachmentBubble token={token} att={m.attachment} />}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={listBottomRef} />
              </div>

              <ScrollToBottomButton
                visible={showScrollToBottom}
                label="滚动到底部"
                onClick={scrollToBottom}
              />

              <ComposerFrame
                className="border-t-0 bg-surface-recessed/25 px-[var(--ao-space-pane-pad-x)] pb-4 pt-2"
                value={draft}
                onChange={setDraft}
                onSubmit={() => void handleSend()}
                onPaste={handlePaste}
                placeholder={`输入消息，拖拽文件或 Ctrl+V 粘贴截图发送给 ${activeConv.deviceName}…`}
                attachments={
                  stagedFile ? (
                    <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-border-seam bg-surface-recessed px-3 py-1.5 text-xs">
                      <div className="flex min-w-0 items-center gap-2">
                        <Icon
                          name={stagedFile.type.startsWith('image/') ? 'eye' : 'file'}
                          size={14}
                          className="text-primary"
                        />
                        <span className="truncate font-medium">
                          {stagedFile.name || 'clipboard-image.png'}
                        </span>
                        <span className="text-muted-foreground">
                          ({formatBytes(stagedFile.size)})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setStagedFile(null)}
                        className="cursor-pointer text-muted-foreground hover:text-foreground"
                      >
                        移除
                      </button>
                    </div>
                  ) : undefined
                }
                leftControls={
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      className="hidden"
                      onChange={(e) => {
                        stageFile(e.target.files?.[0] ?? null);
                        e.target.value = '';
                      }}
                    />
                    <Button kind="quiet" onClick={() => fileInputRef.current?.click()}>
                      <Icon name="plus" size={13} />
                      图片 / 文件
                    </Button>
                    <Select
                      value={level}
                      onValueChange={(v) => setLevel(v as 'info' | 'warning' | 'urgent')}
                    >
                      <SelectTrigger aria-label="通知级别" className="h-8 w-28 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="info">普通通知</SelectItem>
                        <SelectItem value="warning">警告提醒</SelectItem>
                        <SelectItem value="urgent">紧急通知</SelectItem>
                      </SelectContent>
                    </Select>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground select-none">
                      <Checkbox
                        checked={requireAck}
                        onCheckedChange={(v) => setRequireAck(Boolean(v))}
                      />
                      <span>需确认已读</span>
                    </label>
                  </>
                }
                rightControls={
                  <Button
                    kind="primary"
                    disabled={sending || (!draft.trim() && !stagedFile)}
                    onClick={() => void handleSend()}
                  >
                    {sending ? '发送中…' : '发送'}
                  </Button>
                }
              />
            </>
          )}
        </Card>

        {rightOpen && activeConv && (
          <DockableDevicePanel
            tab={rightTab}
            onTabChange={setRightTab}
            widthPct={rightWidthPct}
            expanded={rightFull}
            full={rightFull}
            onToggleFull={() => setRightFull((v) => !v)}
            onClose={() => {
              setRightOpen(false);
              setRightFull(false);
            }}
            onStartResize={startResizeRightPanel}
            devices={rightPanelDevices}
            effectiveDeviceId={selectedDeviceId}
            deviceRow={activeDeviceRow}
            deviceDetail={deviceDetailQuery.data}
            deviceDetailLoading={deviceDetailQuery.isPending}
            deviceDetailFetching={deviceDetailQuery.isFetching}
            onRefreshDeviceDetail={() => void deviceDetailQuery.refetch()}
            onOpenDevicePicker={() => navigate(`/devices/${selectedDeviceId}`)}
          />
        )}
      </div>

      <ConfirmDialog
        open={clearOpen}
        title="清空设备会话记录"
        description={`确认清空「${activeConv?.deviceName ?? ''}」的全部服务端消息与附件吗？此操作不可撤销。`}
        confirmText="确认清空"
        destructive
        onConfirm={() => void handleClear()}
        onCancel={() => setClearOpen(false)}
      />

      {broadcastOpen && token && (
        <BroadcastNoticeDialog
          token={token}
          conversations={conversations}
          onClose={() => setBroadcastOpen(false)}
          onSent={() => {
            setBroadcastOpen(false);
            void queryClient.invalidateQueries({ queryKey: ['ops-chat-conversations'] });
            void queryClient.invalidateQueries({ queryKey: ['ops-chat-messages'] });
          }}
        />
      )}
    </SplitWorkspace>
  );
}
