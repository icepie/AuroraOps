import { ApiError, createApiClient } from './client';

const request = createApiClient(window.location.href);

export type AgentAPIProtocol = 'openai-completions' | 'openai-responses' | 'anthropic-messages';

export interface AgentStatus {
  enabled: boolean;
  configured: boolean;
  api: AgentAPIProtocol;
  model: string;
  allowCua: boolean;
  allowExec: boolean;
  allowFiles: boolean;
  allowTelemetry: boolean;
  reasoningEffort: string;
}

export interface AgentConfig {
  enabled: boolean;
  api: AgentAPIProtocol;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  model: string;
  maxOutputTokens: number;
  maxTurns: number;
  reasoningEffort: string;
  systemPrompt: string;
  allowCua: boolean;
  allowExec: boolean;
  allowFiles: boolean;
  allowTelemetry: boolean;
  updatedAt?: string;
}

export interface AgentConfigSavePayload {
  enabled: boolean;
  api: AgentAPIProtocol;
  baseUrl: string;
  apiKey?: string;
  clearApiKey?: boolean;
  model: string;
  maxOutputTokens: number;
  maxTurns: number;
  reasoningEffort: string;
  systemPrompt: string;
  allowCua: boolean;
  allowExec: boolean;
  allowFiles: boolean;
  allowTelemetry: boolean;
}

export interface AgentThread {
  id: number;
  userId: number;
  title: string;
  deviceId: number;
  deviceIds?: number[];
  model: string;
  pinnedAt?: number;
  inputTokens: number;
  outputTokens: number;
  createdAt: string;
  updatedAt: string;
  running?: boolean;
  waiting?: boolean;
}

export interface AgentToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface AgentMessage {
  id: number;
  threadId: number;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  reasoning?: string;
  toolCallsJson?: string;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  inputTokens?: number;
  outputTokens?: number;
  createdAt: string;
}

export type AgentPermMode = 'auto' | 'ask' | 'ask_all';

export interface AgentQueueItem {
  id: string;
  text: string;
  images?: Array<{ name: string; mime: string; data: string }>;
}

export interface AgentImageAttachment {
  name: string;
  mime: string;
  data: string; // base64 without data: prefix
  previewUrl?: string;
}

export interface AgentToolUIHint {
  panel: 'desktop' | 'files' | 'file' | 'telemetry' | 'terminal';
  deviceId?: number;
  path?: string;
  cuaTool?: string;
  viewOnly?: boolean;
  refresh?: boolean;
}

export type AgentStreamEvent =
  | { type: 'user_message'; text: string }
  | { type: 'assistant_start'; messageId: string }
  | { type: 'user_input'; messageId: string; text: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_start'; id: string; name: string; args: string; summary?: string; uiHint?: AgentToolUIHint }
  | { type: 'tool_end'; id: string; name: string; result: string; diff?: string; isError?: boolean; uiHint?: AgentToolUIHint }
  | { type: 'todo'; todos: Array<{ content: string; status: string; blocker?: string }> }
  | { type: 'approval_request'; id: string; name: string; args: string; summary?: string; uiHint?: AgentToolUIHint }
  | { type: 'approval_resolved'; id: string; decision: string }
  | {
      type: 'ask_request';
      id: string;
      question: string;
      options?: Array<{ label: string; description?: string }>;
    }
  | { type: 'ask_resolved'; id: string; answer: string }
  | { type: 'queue'; items: AgentQueueItem[] }
  | { type: 'subagent_start'; id: string; task: string; tools?: string[] }
  | {
      type: 'subagent_update';
      id: string;
      kind: 'text' | 'reasoning' | 'tool_start' | 'tool_end';
      delta?: string;
      toolId?: string;
      name?: string;
      summary?: string;
      isError?: boolean;
      result?: string;
    }
  | { type: 'subagent_end'; id: string; ok: boolean; result?: string; error?: string }
  | { type: 'run_paused'; paused: boolean }
  | { type: 'run_resumed'; paused: boolean }
  | { type: 'done'; thread?: AgentThread; usage?: { inputTokens: number; outputTokens: number } }
  | { type: 'error'; message: string };

export function getAgentStatus(token: string, signal?: AbortSignal) {
  return request<AgentStatus>('/opsAgent/status', { token, signal });
}

export interface AgentModelInfo {
  id: string;
  label?: string;
}

export function listAgentModels(token: string, signal?: AbortSignal) {
  return request<{ models: AgentModelInfo[] }>('/opsAgent/models', { token, signal });
}

export function getAgentConfig(token: string, signal?: AbortSignal) {
  return request<AgentConfig>('/opsAgent/config', { token, signal });
}

export function saveAgentConfig(token: string, body: AgentConfigSavePayload) {
  return request<AgentConfig>('/opsAgent/config', { method: 'POST', body, token });
}

export function testAgentConfig(
  token: string,
  body: { api: AgentAPIProtocol; baseUrl: string; apiKey?: string; model: string },
) {
  return request<{ ok: boolean; latencyMs: number; reply: string }>('/opsAgent/config/test', {
    method: 'POST',
    body,
    token,
  });
}

export interface AgentHistoryHit {
  thread: string;
  messageId: string;
  title: string;
  snippet: string;
  role?: string;
  createdAt?: string;
}

export function searchAgentHistory(
  token: string,
  params: { q: string; thread?: number },
  signal?: AbortSignal,
) {
  const qs = new URLSearchParams({ q: params.q });
  if (params.thread) qs.set('thread', String(params.thread));
  return request<{ hits: AgentHistoryHit[] }>(`/opsAgent/history/search?${qs.toString()}`, {
    token,
    signal,
  });
}

export function listAgentThreads(token: string, signal?: AbortSignal) {
  return request<{ list: AgentThread[] }>('/opsAgent/threads', { token, signal });
}

export function createAgentThread(
  token: string,
  body: { title?: string; deviceId?: number; deviceIds?: number[] },
) {
  return request<AgentThread>('/opsAgent/threads', { method: 'POST', body, token });
}

export function getAgentThread(
  token: string,
  id: number,
  signal?: AbortSignal,
  page?: { limit?: number; before?: number },
) {
  const qs = new URLSearchParams();
  if (page?.limit) qs.set('limit', String(page.limit));
  if (page?.before) qs.set('before', String(page.before));
  const suffix = qs.size ? `?${qs.toString()}` : '';
  return request<{
    thread: AgentThread;
    messages: AgentMessage[];
    running?: boolean;
    hasMore?: boolean;
  }>(`/opsAgent/threads/${id}${suffix}`, { token, signal });
}

export function updateAgentThread(
  token: string,
  id: number,
  body: {
    title?: string;
    model?: string;
    pinned?: boolean;
    deviceId?: number;
    deviceIds?: number[];
  },
) {
  return request<AgentThread>(`/opsAgent/threads/${id}/update`, { method: 'POST', body, token });
}

export function forkAgentThread(
  token: string,
  id: number,
  messageId: number,
  mode: 'up_to' | 'before' = 'up_to',
) {
  return request<AgentThread>(`/opsAgent/threads/${id}/fork`, {
    method: 'POST',
    body: mode === 'up_to' ? { messageId } : { messageId, mode },
    token,
  });
}

export function resetAgentThread(token: string, id: number) {
  return request<{ thread: AgentThread; reset: boolean }>(`/opsAgent/threads/${id}/reset`, {
    method: 'POST',
    token,
  });
}

export function recoverAgentHistory(token: string, id: number) {
  return request<{ recovered: number }>(`/opsAgent/threads/${id}/history/recover`, {
    method: 'POST',
    token,
  });
}

export function deleteAgentThread(token: string, id: number) {
  return request<{ deleted: boolean }>(`/opsAgent/threads/${id}/delete`, { method: 'POST', token });
}

export function approveAgentTool(
  token: string,
  threadId: number,
  id: string,
  decision: 'approved' | 'always' | 'denied',
) {
  return request<{ ok: boolean }>(`/opsAgent/threads/${threadId}/approve`, {
    method: 'POST',
    body: { id, decision },
    token,
  });
}

export function answerAgentAsk(token: string, threadId: number, id: string, answer: string) {
  return request<{ ok: boolean }>(`/opsAgent/threads/${threadId}/answer`, {
    method: 'POST',
    body: { id, answer },
    token,
  });
}

export function steerAgentThread(
  token: string,
  threadId: number,
  message: string,
  images?: Array<{ name: string; mime: string; data: string }>,
) {
  return request<{ queued: boolean; id?: string; queue?: AgentQueueItem[] }>(
    `/opsAgent/threads/${threadId}/steer`,
    {
      method: 'POST',
      body: { message, ...(images && images.length > 0 ? { images } : {}) },
      token,
    },
  );
}

export function cancelAgentSubagent(token: string, threadId: number, id: string) {
  return request<{ cancelled: boolean }>(`/opsAgent/threads/${threadId}/subagent/cancel`, {
    method: 'POST',
    body: { id },
    token,
  });
}

export function steerAgentSubagent(
  token: string,
  threadId: number,
  id: string,
  message: string,
) {
  return request<{ queued: boolean }>(`/opsAgent/threads/${threadId}/subagent/steer`, {
    method: 'POST',
    body: { id, message },
    token,
  });
}

export interface AgentSubagentRecord {
  id: string;
  task: string;
  tools?: string[];
  ok: boolean;
  result?: string;
  error?: string;
  createdAt?: string;
}

export function listAgentSubagents(token: string, threadId: number, signal?: AbortSignal) {
  return request<{ list: AgentSubagentRecord[] }>(`/opsAgent/threads/${threadId}/subagents`, {
    token,
    signal,
  });
}

export function listAgentQueue(token: string, threadId: number, signal?: AbortSignal) {
  return request<{ queue: AgentQueueItem[] }>(`/opsAgent/threads/${threadId}/queue`, { token, signal });
}

export function updateAgentQueueItem(token: string, threadId: number, id: string, text: string) {
  return request<{ queue: AgentQueueItem[] }>(`/opsAgent/threads/${threadId}/queue/update`, {
    method: 'POST',
    body: { id, text },
    token,
  });
}

export function removeAgentQueueItem(token: string, threadId: number, id: string) {
  return request<{ queue: AgentQueueItem[] }>(`/opsAgent/threads/${threadId}/queue/remove`, {
    method: 'POST',
    body: { id },
    token,
  });
}

export function promoteAgentQueueItem(token: string, threadId: number, id: string) {
  return request<{ queue: AgentQueueItem[] }>(`/opsAgent/threads/${threadId}/queue/promote`, {
    method: 'POST',
    body: { id },
    token,
  });
}

export function reorderAgentQueue(token: string, threadId: number, ids: string[]) {
  return request<{ queue: AgentQueueItem[] }>(`/opsAgent/threads/${threadId}/queue/reorder`, {
    method: 'POST',
    body: { ids },
    token,
  });
}

export function stopAgentThread(token: string, threadId: number) {
  return request<{ stopped: boolean }>(`/opsAgent/threads/${threadId}/stop`, {
    method: 'POST',
    token,
  });
}

export function pauseAgentThread(token: string, threadId: number) {
  return request<{ paused: boolean; changed?: boolean }>(`/opsAgent/threads/${threadId}/pause`, {
    method: 'POST',
    token,
  });
}

export function resumeAgentThread(token: string, threadId: number) {
  return request<{ resumed: boolean; paused: boolean }>(`/opsAgent/threads/${threadId}/resume`, {
    method: 'POST',
    token,
  });
}

export function compactAgentThread(token: string, threadId: number, instructions?: string) {
  return request<{ thread: AgentThread; beforeCount: number; afterCount: number }>(
    `/opsAgent/threads/${threadId}/compact`,
    { method: 'POST', body: { instructions: instructions || '' }, token },
  );
}

export async function streamAgentChat(
  token: string,
  threadId: number,
  body: {
    message: string;
    deviceId?: number;
    deviceIds?: number[];
    reasoningEffort?: string;
    permMode?: AgentPermMode;
    images?: Array<{ name: string; mime: string; data: string }>;
  },
  onEvent: (ev: AgentStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const url = new URL(`/admin/opsAgent/threads/${threadId}/chat`, window.location.href);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });

  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const json = (await res.json()) as { message?: string };
      if (json?.message) msg = json.message;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, msg);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const json = (await res.json()) as { code?: number; message?: string };
    if (json?.code && json.code !== 0) {
      throw new ApiError(json.code, json.message || '请求未完成');
    }
    return;
  }

  await readAgentSSE(res, onEvent);
}

async function readAgentSSE(
  res: Response,
  onEvent: (ev: AgentStreamEvent) => void,
): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = '';
  let currentData = '';

  const dispatch = () => {
    if (!currentData) {
      currentEvent = '';
      return;
    }
    try {
      const parsed = JSON.parse(currentData) as Record<string, unknown>;
      const evType = currentEvent || String(parsed.type || '');
      onEvent({ ...parsed, type: evType } as AgentStreamEvent);
    } catch {
      /* ignore malformed frame */
    }
    currentEvent = '';
    currentData = '';
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      if (line === '') {
        dispatch();
      } else if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const part = line.slice(5).trimStart();
        currentData = currentData ? `${currentData}\n${part}` : part;
      }
    }
  }
  dispatch();
}

/** Attach to an already-running turn (e.g. after refresh) and replay its events. */
export async function streamAgentLive(
  token: string,
  threadId: number,
  onEvent: (ev: AgentStreamEvent) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  const url = new URL(`/admin/opsAgent/threads/${threadId}/live`, window.location.href);
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'text/event-stream',
    },
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  if (res.status === 204) return false;
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const json = (await res.json()) as { message?: string };
      if (json?.message) msg = json.message;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, msg);
  }
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) return false;
  await readAgentSSE(res, onEvent);
  return true;
}
