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
  inputTokens: number;
  outputTokens: number;
  createdAt: string;
  updatedAt: string;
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
  createdAt: string;
}

export type AgentStreamEvent =
  | { type: 'assistant_start'; messageId: string }
  | { type: 'reasoning'; delta: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_start'; id: string; name: string; args: string; summary?: string }
  | { type: 'tool_end'; id: string; name: string; result: string; isError?: boolean }
  | { type: 'done'; thread?: AgentThread; usage?: { inputTokens: number; outputTokens: number } }
  | { type: 'error'; message: string };

export function getAgentStatus(token: string, signal?: AbortSignal) {
  return request<AgentStatus>('/opsAgent/status', { token, signal });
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

export function listAgentThreads(token: string, signal?: AbortSignal) {
  return request<{ list: AgentThread[] }>('/opsAgent/threads', { token, signal });
}

export function createAgentThread(
  token: string,
  body: { title?: string; deviceId?: number; deviceIds?: number[] },
) {
  return request<AgentThread>('/opsAgent/threads', { method: 'POST', body, token });
}

export function getAgentThread(token: string, id: number, signal?: AbortSignal) {
  return request<{ thread: AgentThread; messages: AgentMessage[] }>(`/opsAgent/threads/${id}`, {
    token,
    signal,
  });
}

export function updateAgentThread(
  token: string,
  id: number,
  body: { title?: string; deviceId?: number; deviceIds?: number[] },
) {
  return request<AgentThread>(`/opsAgent/threads/${id}/update`, { method: 'POST', body, token });
}

export function deleteAgentThread(token: string, id: number) {
  return request<{ deleted: boolean }>(`/opsAgent/threads/${id}/delete`, { method: 'POST', token });
}

export async function streamAgentChat(
  token: string,
  threadId: number,
  body: { message: string; deviceId?: number; deviceIds?: number[]; reasoningEffort?: string },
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

  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = '';
  let currentData = '';

  const dispatch = () => {
    if (!currentData) return;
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
