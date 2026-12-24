import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { DeviceRow } from '../../api/contracts';
import { getDevice } from '../../api/operations';
import { OsIcon } from '../../components/bb/os-icon';
import { ConfirmDialog, PaneHeader, SplitWorkspace } from '../../components/patterns';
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
  Textarea,
  Tooltip,
  appToast,
  cn,
} from '../../components/ui';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { DeviceRail } from '../devices/DeviceRail';
import { useDeviceRailGroups } from '../devices/use-device-rail-groups';
import { AgentRightPanel, type AgentRightPanelTab } from '../agent/rdev/right-panel';
import { BroadcastNoticeDialog } from './BroadcastNoticeDialog';
import {
  clearChatConversation,
  fetchAttachmentBlob,
  handleSupportAction,
  listConversations,
  listMessages,
  markChatRead,
  openChatWS,
  sendChatMessage,
  uploadChatAttachment,
  type ChatAttachment,
  type ChatMessage,
  type ConversationSummary,
} from './api';

function formatBytes(n: number) {
  if (!n || n < 1024) return `${n || 0} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatClock(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function dayKey(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toDateString();
}

function formatDayLabel(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return '今天';
  if (d.toDateString() === yesterday.toDateString()) return '昨天';
  return d.toLocaleDateString([], {
    year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  });
}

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

function AttachmentBubble({
  token,
  att,
  onPreview,
}: {
  token: string;
  att: ChatAttachment;
  onPreview: (url: string, name: string) => void;
}) {
  const [thumbUrl, setThumbUrl] = useState('');
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!att.isImage || !token) return;
    let alive = true;
    let objectUrl = '';
    void fetchAttachmentBlob(token, att.adminUrl)
      .then((blob) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setThumbUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [att.adminUrl, att.isImage, token]);

  async function handleDownload() {
    setDownloading(true);
    try {
      const blob = await fetchAttachmentBlob(token, att.adminUrl, true);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = att.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      appToast.error(err instanceof Error ? err.message : '下载失败');
    } finally {
      setDownloading(false);
    }
  }

  if (att.isImage) {
    return (
      <div className="mt-1.5 space-y-1">
        {thumbUrl ? (
          <button
            type="button"
            onClick={() => onPreview(thumbUrl, att.fileName)}
            className="block cursor-pointer overflow-hidden rounded-lg border border-border-seam bg-black/10"
          >
            <img
              src={thumbUrl}
              alt={att.fileName}
              className="max-h-52 max-w-[260px] object-contain transition-transform hover:scale-[1.02]"
            />
          </button>
        ) : (
          <div className="flex h-24 w-40 items-center justify-center rounded-lg border border-border-seam bg-surface-recessed text-xs text-muted-foreground">
            加载图片中…
          </div>
        )}
        <div className="flex items-center justify-between gap-2 text-[11px] opacity-75">
          <span className="truncate">{att.fileName}</span>
          <button
            type="button"
            onClick={() => void handleDownload()}
            className="cursor-pointer underline hover:opacity-100"
          >
            下载
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-1.5 flex items-center justify-between gap-3 rounded-lg border border-border-seam bg-card/80 px-3 py-2 text-foreground">
      <div className="flex min-w-0 items-center gap-2">
        <Icon name="file" size={16} className="shrink-0 text-primary" />
        <div className="min-w-0">
          <div className="truncate text-xs font-medium">{att.fileName}</div>
          <div className="text-[11px] text-muted-foreground">{formatBytes(att.sizeBytes)}</div>
        </div>
      </div>
      <Button kind="quiet" disabled={downloading} onClick={() => void handleDownload()}>
        <Icon name="download" size={13} />
        下载
      </Button>
    </div>
  );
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
        <span className="truncate" title={preview}>{preview}</span>
        {lastMessage && (
          <time className="shrink-0 text-[10px]" dateTime={lastMessage.createdAt}>
            {formatClock(lastMessage.createdAt)}
          </time>
        )}
      </span>
      {(pendingSupportCount > 0 || unreadCount > 0) && (
        <span className="mt-0.5 flex flex-wrap gap-1">
          {pendingSupportCount > 0 && <Badge tone="destructive" className="px-1 py-0 text-[10px]">协助 {pendingSupportCount}</Badge>}
          {unreadCount > 0 && (
            <span aria-label={`未读 ${unreadCount}`} className="inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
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
  const selectedDeviceId = /^[1-9][0-9]*$/.test(deviceIdParam) && Number.isSafeInteger(Number(deviceIdParam))
    ? Number(deviceIdParam)
    : 0;
  const { refresh: refreshGroups, ...railGroups } = useDeviceRailGroups();
  const [draft, setDraft] = useState('');
  const [level, setLevel] = useState<'info' | 'warning' | 'urgent'>('info');
  const [requireAck, setRequireAck] = useState(false);
  const [stagedFile, setStagedFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; name: string } | null>(null);
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  );
  const [rightOpen, setRightOpen] = useState(false);
  const [rightTab, setRightTab] = useState<AgentRightPanelTab>('desktop');
  const [rightFull, setRightFull] = useState(false);
  const [rightWidthPct, setRightWidthPct] = useState(46);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const listBottomRef = useRef<HTMLDivElement>(null);
  const chatStageRef = useRef<HTMLDivElement>(null);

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
  const devices = useMemo(() => conversations.map((conversation) => ({
    id: conversation.deviceId,
    name: conversation.deviceName,
    hostname: conversation.hostname,
    ip: conversation.ip,
    osName: conversation.osName,
    locationId: conversation.locationId,
    departmentId: conversation.departmentId,
    online: conversation.online,
  })), [conversations]);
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

  const startResizeRightPanel = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const containerWidth = chatStageRef.current?.getBoundingClientRect().width || 1000;
    const startPct = rightWidthPct;
    const onMove = (ev: PointerEvent) => {
      const deltaPct = ((startX - ev.clientX) / containerWidth) * 100;
      setRightWidthPct(Math.min(72, Math.max(28, Math.round(startPct + deltaPct))));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, [rightWidthPct]);

  const openRightTab = useCallback((tab: AgentRightPanelTab) => {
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
  }, [messages.length, selectedDeviceId]);

  // Live WS subscription keeps active thread & conversation list synchronized instantly.
  useEffect(() => {
    if (!token) return;
    return openChatWS(token, (ev) => {
      if (ev.type === 'ready') return;
      void queryClient.invalidateQueries({ queryKey: ['ops-chat-conversations'] });
      if (ev.deviceId && ev.deviceId === selectedDeviceId) {
        void queryClient.invalidateQueries({ queryKey: ['ops-chat-messages', selectedDeviceId] });
      }
    });
  }, [queryClient, selectedDeviceId, token]);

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
          appToast.message(`已粘贴剪贴板${f.type.startsWith('image/') ? '图片' : '文件'}: ${f.name || 'image.png'}`);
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
        const tab: AgentRightPanelTab = msg.supportKind === 'terminal' ? 'terminal' : 'desktop';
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

  const panelShortcuts: { tab: AgentRightPanelTab; icon: 'device' | 'terminal' | 'folder' | 'activity'; label: string }[] = [
    ...(canDesktop ? [{ tab: 'desktop' as const, icon: 'device' as const, label: '远程桌面' }] : []),
    ...(canTerminal ? [{ tab: 'terminal' as const, icon: 'terminal' as const, label: '远程终端' }] : []),
    { tab: 'files', icon: 'folder', label: '文件管理' },
    { tab: 'telemetry', icon: 'activity', label: '性能监控' },
  ];

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox]);

  return (
    <SplitWorkspace
      fillViewport
      rail={
        <DeviceRail
          {...railGroups}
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
          className={cn('h-full w-full md:w-[var(--ao-rail-width)] md:shrink-0', activeConv && 'hidden md:flex')}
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
      {/* Center + Agent-style Right Panel */}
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
        {dragging && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-primary bg-background/85 backdrop-blur-xs">
            <Icon name="plus" size={28} className="text-primary" />
            <div className="text-sm font-medium text-foreground">松开即可添加图片或文件到发送区</div>
          </div>
        )}

        {!activeConv ? (
          <div className="flex flex-1 items-center justify-center p-8">
            <Empty title="请选择一台设备" text="每台受管设备拥有独立的协助与消息会话，支持发送文字、图片、文件及处理远程协助申请。" />
          </div>
        ) : (
          <>
            {/* Header (token-driven PaneHeader) */}
            <PaneHeader
              left={
                <>
                  <Button
                    kind="quiet"
                    size="icon"
                    className="md:hidden"
                    aria-label="返回会话列表"
                    onClick={() => selectDevice('')}
                  >
                    <Icon name="prev" size={14} />
                  </Button>
                  <OsIcon osName={activeConv.osName} className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-foreground">
                        {activeConv.deviceName}
                      </span>
                      <Badge dot tone={activeConv.online ? 'positive' : 'neutral'}>
                        {activeConv.online ? '在线' : '离线（排队补发）'}
                      </Badge>
                    </div>
                    <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {activeConv.ip || activeConv.hostname}
                    </div>
                  </div>
                </>
              }
              right={
                <>
                  {notifPerm === 'default' && (
                    <Button kind="quiet" className="h-7 px-2 text-xs" onClick={() => void requestBrowserNotify()}>
                      <Icon name="bell" size={13} />
                      开启系统通知
                    </Button>
                  )}
                  {!rightOpen && (
                    <div className="flex items-center gap-0.5 rounded-lg border border-border-seam bg-surface-recessed/60 p-0.5">
                      {panelShortcuts
                        .map((x) => (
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

            {/* Messages (token-driven stream inset) */}
            <div className="ao-pane-stream min-h-0 flex-1 overflow-y-auto bg-surface-recessed/25">
              {msgsQuery.isPending ? (
                <PendingRows label="正在加载消息记录…" />
              ) : msgsQuery.isError ? (
                <Feedback title="无法加载消息记录" retry={() => void msgsQuery.refetch()}>
                  {msgsQuery.error instanceof Error ? msgsQuery.error.message : '请求失败，请稍后重试。'}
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
                        <div className="my-4 flex items-center gap-3 text-[11px] text-subtle-foreground first:mt-0">
                          <span className="h-px flex-1 bg-border-seam" />
                          <span>{formatDayLabel(m.createdAt)}</span>
                          <span className="h-px flex-1 bg-border-seam" />
                        </div>
                      )}
                    <div
                      className={cn('flex flex-col', isAdmin ? 'items-end' : 'items-start', cont ? 'mt-1' : 'mt-3.5')}
                    >
                      {!cont && (
                      <div className="mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                        <span>{m.senderName || (isAdmin ? '管理员' : activeConv.deviceName)}</span>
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
                        <div className="w-full max-w-md rounded-xl border border-border-seam bg-card p-3.5 shadow-xs">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                              <Icon name={m.supportKind === 'terminal' ? 'terminal' : 'device'} size={14} className="text-primary" />
                              <span>
                                申请{m.supportKind === 'terminal' ? '终端排查' : '远程桌面协助'}
                              </span>
                            </div>
                            <Badge
                              tone={
                                m.supportStatus === 'pending'
                                  ? 'warning'
                                  : m.supportStatus === 'accepted' || m.supportStatus === 'completed'
                                    ? 'positive'
                                    : 'neutral'
                              }
                            >
                              {m.supportStatus === 'pending'
                                ? '待处理'
                                : m.supportStatus === 'accepted'
                                  ? `已接入 (${m.handlerName || '管理员'})`
                                  : m.supportStatus === 'rejected'
                                    ? '已婉拒'
                                    : m.supportStatus === 'cancelled'
                                      ? '终端已取消'
                                      : '已完成'}
                            </Badge>
                          </div>
                          {m.content && (
                            <p className="mt-2 whitespace-pre-wrap text-xs text-foreground">{m.content}</p>
                          )}
                          {m.supportStatus === 'pending' && (
                            <div className="mt-3 flex items-center gap-2">
                              <Button kind="primary" onClick={() => void handleSupport(m, 'accept')}>
                                立即接入
                              </Button>
                              <Button kind="quiet" onClick={() => void handleSupport(m, 'reject')}>
                                婉拒
                              </Button>
                            </div>
                          )}
                          {m.supportStatus === 'accepted' && (
                            <div className="mt-3 flex items-center gap-2">
                              <Button kind="secondary" onClick={() => void handleSupport(m, 'complete')}>
                                标记已完成
                              </Button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div
                          className={cn(
                            'max-w-[75%] rounded-2xl px-3.5 py-2.5 text-xs shadow-xs',
                            isAdmin
                              ? 'bg-primary text-primary-foreground'
                              : 'border border-border-seam bg-card text-foreground',
                          )}
                        >
                          {m.content && <div className="whitespace-pre-wrap break-words leading-relaxed">{m.content}</div>}
                          {m.attachment && (
                            <AttachmentBubble
                              token={token}
                              att={m.attachment}
                              onPreview={(url, name) => setLightbox({ url, name })}
                            />
                          )}
                        </div>
                      )}
                    </div>
                    </div>
                  );
                })
              )}
              <div ref={listBottomRef} />
            </div>

            {/* Composer (token-aligned inset) */}
            <div className="shrink-0 bg-surface-recessed/25 px-[var(--ao-space-pane-pad-x)] pb-4 pt-2">
              <div className="rounded-xl border border-border-seam bg-card p-3 shadow-xs">
                {stagedFile && (
                  <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-border-seam bg-surface-recessed px-3 py-1.5 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <Icon name={stagedFile.type.startsWith('image/') ? 'eye' : 'file'} size={14} className="text-primary" />
                      <span className="truncate font-medium">{stagedFile.name || 'clipboard-image.png'}</span>
                      <span className="text-muted-foreground">({formatBytes(stagedFile.size)})</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setStagedFile(null)}
                      className="cursor-pointer text-muted-foreground hover:text-foreground"
                    >
                      移除
                    </button>
                  </div>
                )}

                <Textarea
                  rows={2}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onPaste={handlePaste}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSend();
                    }
                  }}
                  placeholder={`输入消息，拖拽文件或 Ctrl+V 粘贴截图发送给 ${activeConv.deviceName}…`}
                  className="min-h-[48px] w-full resize-none border-0 bg-transparent px-1 py-0.5 text-xs shadow-none focus-visible:ring-0"
                />

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border-seam/60 pt-2 text-xs">
                  <div className="flex items-center gap-2">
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
                      <SelectTrigger
                        aria-label="通知级别"
                        className="h-8 w-28 text-xs"
                      >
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
                  </div>
                  <Button
                    kind="primary"
                    disabled={sending || (!draft.trim() && !stagedFile)}
                    onClick={() => void handleSend()}
                  >
                    {sending ? '发送中…' : '发送'}
                  </Button>
                </div>
              </div>
            </div>
          </>
        )}
      </Card>

      {rightOpen && activeConv && (
        <AgentRightPanel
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

      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.name}
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setLightbox(null);
          }}
          onClick={() => setLightbox(null)}
          className="fixed inset-0 z-100 flex items-center justify-center bg-black/80 p-6"
        >
          <div className="relative max-h-full max-w-4xl space-y-2 text-center" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              autoFocus
              aria-label="关闭预览"
              onClick={() => setLightbox(null)}
              className="absolute -top-3 -right-3 flex size-7 cursor-pointer items-center justify-center rounded-full bg-surface text-foreground shadow"
            >
              ×
            </button>
            <img src={lightbox.url} alt={lightbox.name} className="max-h-[80vh] rounded-lg object-contain" />
            <div className="text-xs text-white/80">{lightbox.name}</div>
          </div>
        </div>
      )}
    </SplitWorkspace>
  );
}
