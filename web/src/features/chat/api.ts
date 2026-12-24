import { createApiClient } from '../../api/client';
import { buildAdminWSUrl } from '../../api/telemetry';

export interface ChatAttachment {
  id: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  adminUrl: string;
  clientUrl: string;
}

export interface ChatMessage {
  id: number;
  deviceId: number;
  departmentId: number;
  direction: 'c2s' | 's2c';
  msgType: 'text' | 'image' | 'file' | 'support_request' | 'system';
  senderType: 'client' | 'admin';
  senderId: number;
  senderName: string;
  content: string;
  level: 'info' | 'warning' | 'urgent';
  requireAck: boolean;
  deliveryState: 'queued' | 'delivered' | 'acked' | 'read';
  attachmentId: number;
  attachment?: ChatAttachment;
  supportStatus?: 'pending' | 'accepted' | 'rejected' | 'completed' | 'cancelled' | '';
  supportKind?: 'desktop' | 'terminal' | '';
  handlerUserId?: number;
  handlerName?: string;
  rejectReason?: string;
  deliveredAt?: string | null;
  ackedAt?: string | null;
  handledAt?: string | null;
  createdAt: string;
}

export interface ConversationSummary {
  deviceId: number;
  deviceName: string;
  hostname: string;
  ip: string;
  osName: string;
  locationId?: number;
  departmentId: number;
  online: boolean;
  unreadCount: number;
  pendingSupportCount: number;
  lastMessage?: ChatMessage;
}

export interface WSChatEvent {
  type: 'ready' | 'chat_message' | 'support_status' | 'chat_ack' | 'chat_cleared';
  deviceId?: number;
  departmentId?: number;
  message?: ChatMessage;
  messageId?: number;
  status?: string;
  actorName?: string;
  reason?: string;
}

const api = () => createApiClient(window.location.href);

export function listConversations(token: string) {
  return api()<{ list: ConversationSummary[] }>('/opsChat/conversations', { token });
}

export function listMessages(token: string, deviceId: number, beforeId = 0, limit = 80) {
  const qs = new URLSearchParams({ deviceId: String(deviceId), limit: String(limit) });
  if (beforeId > 0) qs.set('beforeId', String(beforeId));
  return api()<{ list: ChatMessage[] }>(`/opsChat/messages?${qs.toString()}`, { token });
}

export function sendChatMessage(
  token: string,
  body: {
    deviceId?: number;
    deviceIds?: number[];
    content: string;
    level?: 'info' | 'warning' | 'urgent';
    requireAck?: boolean;
    attachmentId?: number;
  },
) {
  return api()<{ list: ChatMessage[] }>('/opsChat/send', {
    token,
    method: 'POST',
    body,
  });
}

export async function uploadChatAttachment(
  token: string,
  deviceId: number,
  file: File,
): Promise<ChatAttachment> {
  const form = new FormData();
  form.append('deviceId', String(deviceId));
  form.append('file', file, file.name || 'attachment');
  return api()<ChatAttachment>('/opsChat/upload', {
    token,
    method: 'POST',
    body: form,
  });
}

export async function fetchAttachmentBlob(
  token: string,
  adminUrl: string,
  download = false,
): Promise<Blob> {
  const url = download ? `${adminUrl}?download=1` : adminUrl;
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'same-origin',
  });
  if (!resp.ok) {
    throw new Error(`下载附件失败 (${resp.status})`);
  }
  return resp.blob();
}

export function markChatRead(token: string, deviceId: number) {
  return api()<null>('/opsChat/read', {
    token,
    method: 'POST',
    body: { deviceId },
  });
}

export function clearChatConversation(token: string, deviceId: number) {
  return api()<null>('/opsChat/clear', {
    token,
    method: 'POST',
    body: { deviceId },
  });
}

export function handleSupportAction(
  token: string,
  body: {
    deviceId: number;
    messageId: number;
    action: 'accept' | 'reject' | 'complete';
    reason?: string;
  },
) {
  return api()<ChatMessage>('/opsChat/support/handle', {
    token,
    method: 'POST',
    body,
  });
}

const TERMINAL_CLOSE = new Set([1008, 4001, 4003, 4401, 4403]);

export function openChatWS(
  token: string,
  onEvent: (ev: WSChatEvent) => void,
  onState?: (state: 'connecting' | 'open' | 'closed') => void,
): () => void {
  if (typeof WebSocket === 'undefined' || !token) return () => {};
  let closed = false;
  let ws: WebSocket | null = null;
  let retryTimer: number | undefined;
  let backoffMs = 1500;
  let retries = 0;

  const connect = () => {
    if (closed) return;
    onState?.('connecting');
    const socket = new WebSocket(buildAdminWSUrl('/opsChat/ws', {}));
    ws = socket;

    socket.addEventListener('open', () => {
      if (closed) {
        socket.close();
        return;
      }
      backoffMs = 1500;
      retries = 0;
      socket.send(JSON.stringify({ token }));
      onState?.('open');
    });

    socket.addEventListener('message', (event) => {
      if (closed || typeof event.data !== 'string') return;
      try {
        const parsed = JSON.parse(event.data) as WSChatEvent;
        onEvent(parsed);
      } catch {
        /* ignore malformed */
      }
    });

    const scheduleReconnect = (code?: number) => {
      if (closed || ws !== socket) return;
      ws = null;
      onState?.('closed');
      if ((code !== undefined && TERMINAL_CLOSE.has(code)) || retries >= 12) {
        closed = true;
        return;
      }
      retries += 1;
      window.clearTimeout(retryTimer);
      const jitter = Math.round(backoffMs * (0.85 + Math.random() * 0.3));
      retryTimer = window.setTimeout(() => {
        backoffMs = Math.min(20_000, Math.round(backoffMs * 1.8));
        connect();
      }, jitter);
    };

    socket.addEventListener('close', (ev) => scheduleReconnect(ev.code));
    socket.addEventListener('error', () => scheduleReconnect());
  };

  connect();
  return () => {
    closed = true;
    window.clearTimeout(retryTimer);
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    ws = null;
  };
}
