import { allowsCredentials, ApiError, createApiClient } from './client';

function request<T>(path: `/${string}`, options?: Parameters<ReturnType<typeof createApiClient>>[1]) {
  return createApiClient(window.location.href)<T>(path, options);
}

export const ENROLLMENT_IMAGE_ID_PATTERN = /^img_[A-Za-z0-9_-]{8,128}$/;

export async function fetchEnrollmentImageBlob(
  token: string,
  deviceId: number,
  fileId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  if (!Number.isSafeInteger(deviceId) || deviceId <= 0 || !ENROLLMENT_IMAGE_ID_PATTERN.test(fileId)) {
    throw new ApiError(400, '无效的设备或图片标识。');
  }
  const page = new URL(window.location.href);
  if (!allowsCredentials(page)) {
    throw new ApiError(0, '需要 HTTPS 或本机预览才能安全读取受保护图片。');
  }
  const url = new URL(`/admin/enrollment/images/${encodeURIComponent(fileId)}`, page);
  url.searchParams.set('deviceId', String(deviceId));
  if (url.origin !== page.origin || !url.pathname.startsWith('/admin/enrollment/images/')) {
    throw new ApiError(0, '无效的图片请求地址。');
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'image/png,image/jpeg,image/*',
      },
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, '无法读取受保护的登记图片，请稍后重试。');
  }

  if (!response.ok) {
    if (response.status === 401) throw new ApiError(401, '会话已失效，请重新登录。');
    if (response.status === 403) throw new ApiError(403, '没有查看登记图片的权限。');
    if (response.status === 404) throw new ApiError(404, '图片不存在或不属于该设备。');
    throw new ApiError(response.status, '无法读取登记图片。');
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('image/')) {
    throw new ApiError(403, '服务端未返回有效图片内容。');
  }
  return response.blob();
}

export interface EnrollmentTokenItem {
  id: number;
  tokenId: string;
  label: string;
  locationHint: string;
  allowedLocationIds?: number[];
  createdByUsername: string;
  expiresAt: string;
  usedAt?: string | null;
  usedByDeviceId?: number;
  usedByDeviceUuid?: string;
  revokedAt?: string | null;
  revokedByUsername?: string;
  revokeReason?: string;
  createdAt: string;
}

export interface ProfileFieldItem {
  id?: number;
  fieldKey: string;
  label: string;
  description?: string;
  fieldType:
    | 'short_text'
    | 'long_text'
    | 'richtext'
    | 'integer'
    | 'decimal'
    | 'single_select'
    | 'multi_select'
    | 'region'
    | 'image';
  required: boolean;
  enabled: boolean;
  sort: number;
  templateVersion?: number;
  configJson?: string;
}

export interface EnrolledDeviceItem {
  id: number;
  deviceId: number;
  deviceUuid: string;
  deviceName: string;
  location: string;
  bindingState: 'enrolled' | 'conflict' | 'revoked';
  online: boolean;
  profileVersion: number;
  clientCore: string;
  clientGui: string;
  enrolledAt: string;
  conflictReason?: string;
  lastDiagnosticAt?: string | null;
  profileValues: Record<string, unknown>;
}

export interface EnrollmentAuditItem {
  id: number;
  action: string;
  actorType: string;
  actorId: string;
  deviceId: number;
  deviceUuid: string;
  tokenId: string;
  summary: string;
  createdAt: string;
}

export interface AccessPasswordStatus {
  configured: boolean;
  enabled: boolean;
  locationHint: string;
  allowedLocationIds: number[];
  updatedByUsername: string;
  updatedAt?: string;
}

export function getAccessPassword(token: string, signal?: AbortSignal) {
  return request<AccessPasswordStatus>('/enrollment/access-password', { token, signal });
}

export function saveAccessPassword(
  token: string,
  payload: {
    enabled: boolean;
    password?: string;
    locationHint?: string;
    allowedLocationIds?: number[];
  },
) {
  return request<AccessPasswordStatus>('/enrollment/access-password', {
    method: 'POST',
    token,
    body: payload,
  });
}

export function listEnrollmentTokens(token: string, signal?: AbortSignal) {
  return request<{ list: EnrollmentTokenItem[] }>('/enrollment/tokens', { token, signal });
}

export function issueEnrollmentToken(
  token: string,
  input: { label: string; locationHint: string; ttlMinutes: number; allowedLocationIds?: number[] },
) {
  return request<{ token: EnrollmentTokenItem; enrollmentToken: string }>('/enrollment/tokens', {
    token,
    method: 'POST',
    body: input,
  });
}

export function revokeEnrollmentToken(token: string, tokenId: string, reason: string) {
  return request<null>('/enrollment/tokens/revoke', {
    token,
    method: 'POST',
    body: { tokenId, reason },
  });
}

export function listProfileFields(token: string, signal?: AbortSignal) {
  return request<{ list: ProfileFieldItem[]; templateVersion: number }>('/enrollment/fields', {
    token,
    signal,
  });
}

export function saveProfileField(token: string, field: ProfileFieldItem) {
  return request<ProfileFieldItem>('/enrollment/fields/save', {
    token,
    method: 'POST',
    body: field,
  });
}

export function listEnrolledDevices(token: string, signal?: AbortSignal) {
  return request<{ list: EnrolledDeviceItem[] }>('/enrollment/devices', { token, signal });
}

export function revokeEnrolledDevice(token: string, deviceId: number, reason: string) {
  return request<null>('/enrollment/devices/revoke', {
    token,
    method: 'POST',
    body: { deviceId, reason },
  });
}

export function listEnrollmentAudits(token: string, signal?: AbortSignal) {
  return request<{ list: EnrollmentAuditItem[] }>('/enrollment/audits', { token, signal });
}
