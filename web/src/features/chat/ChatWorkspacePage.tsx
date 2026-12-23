import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { OsIcon } from '../../components/bb/os-icon';
import { ConfirmDialog } from '../../components/patterns';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Empty,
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
  cn,
} from '../../components/ui';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { StatusDot } from '../devices/monitor-primitives';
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

export function ChatWorkspacePage() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialDeviceId = Number(searchParams.get('deviceId') ?? 0) || 0;

  const [selectedDeviceId, setSelectedDeviceId] = useState<number>(initialDeviceId);
  const [search, setSearch] = useState('');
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

  const fileInputRef = useRef<HTMLInputElement>(null);
  const listBottomRef = useRef<HTMLDivElement>(null);

  const convsQuery = useQuery({
    queryKey: ['ops-chat-conversations'],
    queryFn: () => listConversations(token),
    enabled: Boolean(token),
  });

  const conversations = useMemo(() => convsQuery.data?.list ?? [], [convsQuery.data]);

  useEffect(() => {
    if (initialDeviceId > 0) {
      setSelectedDeviceId(initialDeviceId);
    } else if (selectedDeviceId === 0 && conversations.length > 0) {
      setSelectedDeviceId(conversations[0].deviceId);
    }
  }, [conversations, initialDeviceId, selectedDeviceId]);

  const activeConv = useMemo(
    () => conversations.find((c) => c.deviceId === selectedDeviceId) ?? null,
    [conversations, selectedDeviceId],
  );

  const msgsQuery = useQuery({
    queryKey: ['ops-chat-messages', selectedDeviceId],
    queryFn: () => listMessages(token, selectedDeviceId),
    enabled: Boolean(token && selectedDeviceId > 0),
  });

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

  const filteredConversations = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        c.deviceName.toLowerCase().includes(q) ||
        c.hostname.toLowerCase().includes(q) ||
        c.ip.toLowerCase().includes(q),
    );
  }, [conversations, search]);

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
        if (msg.supportKind === 'terminal') {
          navigate(`/ops/terminal?deviceId=${msg.deviceId}`);
        } else {
          navigate(`/ops/desktop?deviceId=${msg.deviceId}`);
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

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightbox(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox]);

  return (
    <div className="flex h-[calc(100vh-148px)] min-h-[540px] gap-3">
      {/* Left: 1:1 Device Conversations */}
      <Card
        className={cn(
          'flex w-full shrink-0 flex-col overflow-hidden md:w-76',
          selectedDeviceId > 0 ? 'hidden md:flex' : 'flex',
        )}
      >
        <div className="border-b border-border-seam p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-semibold text-foreground">设备会话</span>
              <Badge tone="neutral">{conversations.length} 台</Badge>
            </div>
            <Button
              kind="secondary"
              className="h-7 px-2 text-xs"
              onClick={() => setBroadcastOpen(true)}
            >
              <Icon name="bell" size={12} />
              <span>批量通知</span>
            </Button>
          </div>
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索设备名、主机名或 IP…"
            className="h-8 text-xs"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {convsQuery.isPending ? (
            <div className="p-2">
              <PendingRows label="正在加载会话列表…" />
            </div>
          ) : convsQuery.isError ? (
            <div className="p-2">
              <Feedback title="无法加载会话列表" retry={() => void convsQuery.refetch()}>
                {convsQuery.error instanceof Error ? convsQuery.error.message : '请求失败，请稍后重试。'}
              </Feedback>
            </div>
          ) : filteredConversations.length === 0 ? (
            <div className="p-4 text-center text-xs text-muted-foreground">暂无匹配设备</div>
          ) : (
            filteredConversations.map((c) => {
              const active = c.deviceId === selectedDeviceId;
              const preview = c.lastMessage
                ? c.lastMessage.msgType === 'support_request'
                  ? `[远程协助] ${c.lastMessage.content || '请求接入'}`
                  : c.lastMessage.attachment
                    ? `[${c.lastMessage.attachment.isImage ? '图片' : '文件'}] ${c.lastMessage.attachment.fileName}`
                    : c.lastMessage.content
                : '暂无消息记录';
              return (
                <button
                  key={c.deviceId}
                  type="button"
                  onClick={() => {
                    setSelectedDeviceId(c.deviceId);
                    setSearchParams({ deviceId: String(c.deviceId) });
                  }}
                  className={cn(
                    'flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors',
                    active ? 'bg-state-active' : 'hover:bg-state-hover',
                  )}
                >
                  <div className="relative mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border-seam bg-card">
                    <OsIcon osName={c.osName} className="size-4 text-muted-foreground" />
                    <StatusDot
                      online={c.online}
                      className="absolute -right-0.5 -bottom-0.5 size-2.5 ring-2 ring-card"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-xs font-medium text-foreground">{c.deviceName}</span>
                      <span className="shrink-0 text-[10px] text-muted-foreground">
                        {formatClock(c.lastMessage?.createdAt)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-1">
                      <span className="truncate text-[11px] text-muted-foreground">{preview}</span>
                      <div className="flex shrink-0 items-center gap-1">
                        {c.pendingSupportCount > 0 && (
                          <Badge tone="destructive" className="px-1 py-0 text-[10px]">
                            协助 {c.pendingSupportCount}
                          </Badge>
                        )}
                        {c.unreadCount > 0 && (
                          <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                            {c.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </Card>

      {/* Right: Active Device Conversation */}
      <Card
        className={cn(
          'relative min-w-0 flex-1 flex-col overflow-hidden',
          selectedDeviceId > 0 ? 'flex' : 'hidden md:flex',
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
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam bg-sidebar/50 px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <Button
                  kind="quiet"
                  size="icon"
                  className="md:hidden"
                  aria-label="返回会话列表"
                  onClick={() => {
                    setSelectedDeviceId(0);
                    setSearchParams({});
                  }}
                >
                  <Icon name="prev" size={14} />
                </Button>
                <OsIcon osName={activeConv.osName} className="size-4 text-muted-foreground" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-foreground">
                      {activeConv.deviceName}
                    </span>
                    <Badge tone={activeConv.online ? 'positive' : 'neutral'}>
                      {activeConv.online ? '在线' : '离线（消息将排队补发）'}
                    </Badge>
                  </div>
                  <div className="font-mono text-[11px] text-muted-foreground">
                    {activeConv.ip || activeConv.hostname}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {notifPerm === 'default' && (
                  <Button kind="quiet" onClick={() => void requestBrowserNotify()}>
                    <Icon name="bell" size={13} />
                    开启系统通知
                  </Button>
                )}
                {canDesktop && (
                  <Button onClick={() => navigate(`/ops/desktop?deviceId=${activeConv.deviceId}`)}>
                    <Icon name="device" size={13} />
                    桌面控制
                  </Button>
                )}
                {canTerminal && (
                  <Button onClick={() => navigate(`/ops/terminal?deviceId=${activeConv.deviceId}`)}>
                    <Icon name="terminal" size={13} />
                    终端控制
                  </Button>
                )}
                <Button kind="quiet" onClick={() => setClearOpen(true)}>
                  <Icon name="delete" size={13} />
                  清空会话
                </Button>
              </div>
            </div>

            {/* Messages */}
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-surface-recessed/30 p-4">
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
                messages.map((m) => {
                  const isAdmin = m.senderType === 'admin';
                  return (
                    <div
                      key={m.id}
                      className={cn('flex flex-col', isAdmin ? 'items-end' : 'items-start')}
                    >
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
                  );
                })
              )}
              <div ref={listBottomRef} />
            </div>

            {/* Composer (Chat-UI floating rounded box) */}
            <div className="shrink-0 bg-surface-recessed/30 px-4 pb-3 pt-1">
              <div className="rounded-2xl border border-border-seam bg-card p-3 shadow-sm">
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
    </div>
  );
}
