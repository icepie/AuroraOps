import { useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button, Icon, Tooltip, appToast } from '../../components/ui';
import { useSession } from '../../state/session';
import { listConversations, openChatWS, type WSChatEvent } from './api';

export function ChatNotificationBell() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const locationRef = useRef(location.pathname + location.search);
  locationRef.current = location.pathname + location.search;

  const convsQuery = useQuery({
    queryKey: ['ops-chat-conversations'],
    queryFn: () => listConversations(token),
    enabled: Boolean(token),
    staleTime: 30_000,
  });

  const { totalUnread, pendingSupport } = useMemo(() => {
    const list = convsQuery.data?.list ?? [];
    let unread = 0;
    let pending = 0;
    for (const c of list) {
      unread += c.unreadCount;
      pending += c.pendingSupportCount;
    }
    return { totalUnread: unread, pendingSupport: pending };
  }, [convsQuery.data]);

  useEffect(() => {
    if (!token) return;
    return openChatWS(token, (ev: WSChatEvent) => {
      if (ev.type === 'ready') return;
      void queryClient.invalidateQueries({ queryKey: ['ops-chat-conversations'] });
      if (ev.deviceId) {
        void queryClient.invalidateQueries({ queryKey: ['ops-chat-messages', ev.deviceId] });
      }
      if (ev.type === 'chat_message' && ev.message?.direction === 'c2s') {
        const msg = ev.message;
        const isSupport = msg.msgType === 'support_request';
        const title = isSupport
          ? `${msg.senderName || `设备 #${msg.deviceId}`} 申请远程协助`
          : `${msg.senderName || `设备 #${msg.deviceId}`} 发来新消息`;
        const body = msg.content || (msg.attachment ? `[${msg.attachment.isImage ? '图片' : '文件'}] ${msg.attachment.fileName}` : '请及时查看');

        if (!locationRef.current.startsWith('/ops/chat')) {
          if (isSupport) {
            appToast.warning(`${title}: ${body.slice(0, 60)}`);
          } else {
            appToast.message(`${title}: ${body.slice(0, 60)}`);
          }
        }

        if (
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted' &&
          (document.visibilityState === 'hidden' || isSupport || msg.level === 'urgent')
        ) {
          try {
            const n = new Notification(title, { body, tag: `auroraops-chat-${msg.deviceId}` });
            n.onclick = () => {
              window.focus();
              navigate(`/ops/chat?deviceId=${msg.deviceId}`);
              n.close();
            };
          } catch {
            /* ignore unsupported browser notification context */
          }
        }
      }
    });
  }, [navigate, queryClient, token]);

  const badgeCount = pendingSupport > 0 ? pendingSupport : totalUnread;

  return (
    <Tooltip label={pendingSupport > 0 ? `协助与消息（${pendingSupport} 条待处理协助）` : '协助与消息'}>
      <Button
        aria-label="协助与消息"
        kind="quiet"
        size="icon"
        className="relative"
        onClick={() => navigate('/ops/chat')}
      >
        <Icon name="bell" size={16} />
        {badgeCount > 0 && (
          <span
            className={`absolute -top-0.5 -right-0.5 inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold text-white ${
              pendingSupport > 0 ? 'bg-destructive' : 'bg-primary'
            }`}
          >
            {badgeCount > 99 ? '99+' : badgeCount}
          </span>
        )}
      </Button>
    </Tooltip>
  );
}
