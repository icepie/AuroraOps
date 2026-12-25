import { ApiError, createApiClient } from './client';
import type {
  Choice,
  Device,
  DeviceFilters,
  DeviceRow,
  LocationChoice,
  LoginInput,
  Member,
  PageData,
  Session,
} from './contracts';

const request = () => createApiClient(window.location.href);

export async function signIn(input: LoginInput): Promise<Session> {
  const session = await request()<Session>('/site/accountLogin', { method: 'POST', body: input });
  const nowMs = Date.now();
  const clockOffsetMs =
    typeof session?.serverTime === 'number' && Number.isFinite(session.serverTime)
      ? session.serverTime * 1000 - nowMs
      : 0;
  const effectiveNowMs = nowMs + clockOffsetMs;
  if (!session?.token || !Number.isFinite(session.expires) || session.expires * 1000 <= effectiveNowMs) {
    throw new ApiError(0, '服务未返回有效的登录会话。');
  }
  return clockOffsetMs !== 0 ? { ...session, clockOffsetMs } : session;
}

export function signOut(token: string) {
  return request()<null>('/site/logout', { token, method: 'POST' });
}

export function verifyOwnPassword(token: string, password: string) {
  return request()<{ verified: boolean }>('/member/verifyPassword', {
    token,
    method: 'POST',
    body: { password },
  });
}

export function getMember(token: string, signal?: AbortSignal) {
  return request()<Member>('/member/info', { token, signal });
}

export function getDynamicRoutes(token: string, signal?: AbortSignal) {
  return request()<unknown>('/role/dynamic', { token, signal });
}

export function getDevices(token: string, filters: DeviceFilters, signal?: AbortSignal) {
  const { name, status, groupId, locationId, departmentId, delivery, page, pageSize } = filters;
  return request()<PageData<DeviceRow>>('/opsDevice/list', {
    token,
    signal,
    query: { name: name.trim(), status, groupId, locationId: locationId ?? '', departmentId: departmentId ?? '', delivery: delivery ? 'true' : undefined, page, pageSize },
  });
}

export function getDevice(token: string, id: string, signal?: AbortSignal) {
  return request()<Device>('/opsDevice/view', { token, signal, query: { id } });
}

export function getDeviceGroups(token: string, signal?: AbortSignal) {
  return request()<Choice[]>('/opsDeviceGroup/option', { token, signal });
}

export function getLocationOptions(token: string, signal?: AbortSignal) {
  return request()<{ list: LocationChoice[] | null }>('/opsLocation/option', { token, signal });
}

export function saveDevice(token: string, device: Partial<Device> & { id: number; name: string }) {
  return request()<{ id: number }>('/opsDevice/edit', { token, method: 'POST', body: device });
}

export function saveDeviceDepartment(token: string, id: number, departmentId: number) {
  return request()<unknown>('/opsDevice/edit', { token, method: 'POST', body: { id, departmentId, departmentOnly: true } });
}

export function renameDevice(token: string, id: number, name: string) {
  return request()<{ id: number; name: string }>('/opsDevice/edit', {
    token,
    method: 'POST',
    body: { id, name, nameOnly: true },
  });
}

export function setDeviceStatus(token: string, id: number, status: 1 | 2) {
  return request()<unknown>('/opsDevice/status', {
    token,
    method: 'POST',
    body: { id, status },
  });
}

export function deleteDevice(token: string, id: number) {
  return request()<unknown>('/opsDevice/delete', {
    token,
    method: 'POST',
    body: { id },
  });
}

export type BatchPowerAction = 'wol' | 'reboot' | 'shutdown';

export interface BatchPowerItemResult {
  deviceId: number;
  deviceName: string;
  ok: boolean;
  code: string;
  message: string;
  targets?: string[];
}

export interface BatchPowerResponse {
  action: BatchPowerAction;
  total: number;
  succeeded: number;
  failed: number;
  results: BatchPowerItemResult[];
}

export function batchDevicePower(token: string, action: BatchPowerAction, ids: number[]) {
  return request()<BatchPowerResponse>('/opsDevice/batchPower', {
    token,
    method: 'POST',
    body: { action, ids },
  });
}

export interface BatchExecItemResult {
  deviceId: number;
  deviceName: string;
  ok: boolean;
  code: string;
  message: string;
  exitCode: number;
  stdout?: string;
  stderr?: string;
  durationMs: number;
  truncated?: boolean;
}

export interface BatchExecResponse {
  command: string;
  total: number;
  succeeded: number;
  failed: number;
  results: BatchExecItemResult[];
}

export function batchDeviceExec(token: string, command: string, ids: number[], timeoutSec = 30) {
  return request()<BatchExecResponse>('/opsDevice/batchExec', {
    token,
    method: 'POST',
    body: { command, ids, timeoutSec },
  });
}

export interface DiscoveredClient {
  deviceUuid: string;
  deviceName: string;
  hostname: string;
  ip: string;
  port: number;
  localIps?: string[];
  macAddresses?: string[];
  osName: string;
  arch: string;
  clientVersion: string;
  clientEnrolled: boolean;
  clientServerUrl: string;
  registered: boolean;
  deviceId?: number;
  registeredName?: string;
  online: boolean;
  lastSeenAt: string;
}

export interface DeviceScanMeta {
  enabled: boolean;
  listening: boolean;
  listenErr?: string;
  serverPort: number;
  clientPort: number;
  subnets?: string[];
  lastScanAt?: string | null;
}

export interface DeviceScanResponse {
  list: DiscoveredClient[];
  meta: DeviceScanMeta;
}

export function getDeviceScan(token: string, signal?: AbortSignal) {
  return request()<DeviceScanResponse>('/opsDevice/scan', { token, signal });
}

export function runDeviceScan(token: string) {
  return request()<DeviceScanResponse>('/opsDevice/scan', { token, method: 'POST', body: {} });
}

export function adoptScannedClient(
  token: string,
  payload: { ip: string; port?: number; deviceName?: string; locationId?: number },
) {
  return request()<{ ok: boolean; deviceId?: number; serverUrl?: string; message?: string }>(
    '/opsDevice/scan/adopt',
    { token, method: 'POST', body: payload },
  );
}
