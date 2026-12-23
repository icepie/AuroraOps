import { allowsCredentials, ApiError, createApiClient } from '../../api/client';

export const platforms = { linux: 'Linux', windows: 'Windows', macos: 'macOS' };
export const architectures = { amd64: 'x86-64 (AMD64)', arm64: 'ARM64', '386': 'x86 (32 位)', riscv64: 'RISC-V 64', loong64: 'LoongArch64' };
export type Platform = keyof typeof platforms;
export type Architecture = keyof typeof architectures;
export const maxReleaseSize = 256 * 1024 * 1024;
export const publicReleasesKey = ['public-client-releases'] as const;
export const adminReleasesKey = ['admin-client-releases'] as const;

export type ClientRelease = {
  id: string;
  version: string;
  platform: Platform;
  arch: Architecture;
  notes: string;
  filename: string;
  size: number;
  sha256: string;
  published: boolean;
  publishedAt: string | null;
  downloadUrl: string;
};
export type DraftMetadata = Pick<ClientRelease, 'version' | 'platform' | 'arch' | 'notes'>;
export type DraftInput = DraftMetadata & { artifact: File };
export type ReleaseAction = 'publish' | 'unpublish';

const releaseID = /^[a-f0-9]{32}$/;
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._+~-]{0,79}$/;
const filenamePattern = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,159}$/;
export const versionHint = '以字母或数字开头，可用 . _ + ~ -，不超过 80 个字符。';
export const filenameHint = '文件名须以字母或数字开头，仅含 . _ + -，不超过 160 个字符。';
export const notesLimit = 16000;
function canMatch(value: unknown, allowed: object): value is string {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(allowed, value);
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(0, '版本数据异常，请刷新页面重试。');
  return value as Record<string, unknown>;
}
function releaseFrom(value: unknown): ClientRelease {
  const row = record(value);
  if (typeof row.id !== 'string' || !releaseID.test(row.id) ||
      typeof row.version !== 'string' || !row.version ||
      !canMatch(row.platform, platforms) || !canMatch(row.arch, architectures) ||
      typeof row.filename !== 'string' || !row.filename ||
      typeof row.size !== 'number' || !Number.isSafeInteger(row.size) || row.size < 1 ||
      typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(row.sha256) ||
      typeof row.published !== 'boolean' ||
      (row.published && (typeof row.publishedAt !== 'string' || Number.isNaN(Date.parse(row.publishedAt))))) {
    throw new ApiError(0, '版本数据异常，请刷新页面重试。');
  }
  const endpoint = '/admin/site/releases/' + row.id + '/download';
  return {
    id: row.id, version: row.version, platform: row.platform as Platform, arch: row.arch as Architecture,
    notes: typeof row.notes === 'string' ? row.notes : '', filename: row.filename, size: row.size, sha256: row.sha256,
    published: row.published, publishedAt: row.published ? row.publishedAt as string : null,
    downloadUrl: row.published && row.downloadUrl === endpoint ? endpoint : '',
  };
}

export function readReleases(payload: unknown, onlyPublished: boolean) {
  const { list } = record(payload);
  if (!Array.isArray(list)) throw new ApiError(0, '版本列表数据异常，请刷新页面重试。');
  return list.map(releaseFrom).filter((row) => !onlyPublished || (row.published && row.downloadUrl.length > 0));
}
export function displayBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}
export function displayDate(date: string) {
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' }).format(new Date(date));
}

function api() {
  return createApiClient(window.location.href);
}
export async function getPublicReleases(signal?: AbortSignal) {
  return readReleases(await api()('/site/releases', { signal }), true);
}
export async function getAdminReleases(token: string, signal?: AbortSignal) {
  return readReleases(await api()('/settings/releases', { token, signal }), false);
}
export function validateMetadata(input: DraftMetadata): DraftMetadata {
  const version = input.version.trim();
  if (!versionPattern.test(version)) throw new ApiError(0, versionHint);
  if (!canMatch(input.platform, platforms) || !canMatch(input.arch, architectures)) throw new ApiError(0, '请选择操作系统和处理器架构。');
  const notes = input.notes.trim();
  if (new TextEncoder().encode(notes).length > notesLimit) throw new ApiError(0, '发布说明过长，请缩短后重试。');
  return { version, platform: input.platform, arch: input.arch, notes };
}
export function artifactError(file: Pick<File, 'name' | 'size'>) {
  if (!file.size || file.size > maxReleaseSize) return '安装包不能为空，且不超过 256 MiB。';
  if (!filenamePattern.test(file.name)) return filenameHint;
  return '';
}
export function draftFormData(input: DraftInput) {
  const metadata = validateMetadata(input);
  const issue = artifactError(input.artifact);
  if (issue) throw new ApiError(0, issue);
  const form = new FormData();
  for (const [name, value] of Object.entries(metadata)) form.set(name, value);
  form.set('artifact', input.artifact);
  return form;
}
export async function updateDraft(token: string, id: string, input: DraftMetadata) {
  if (!releaseID.test(id)) throw new ApiError(0, '版本记录无效，请刷新列表后重试。');
  return releaseFrom(await api()(`/settings/releases/${id}/edit`, { method: 'POST', token, body: validateMetadata(input) }));
}
export async function createDraft(token: string, input: DraftInput) {
  const page = new URL(window.location.href);
  if (!allowsCredentials(page)) throw new ApiError(0, '请使用 HTTPS 或本机地址上传安装包。');
  const body = draftFormData(input);
  let response: Response;
  try {
    response = await fetch(new URL('/admin/settings/releases', page), {
      method: 'POST', headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      body, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    });
  } catch {
    throw new ApiError(0, '上传中断。请检查网络并先刷新列表，确认未重复生成草稿后再重试。');
  }
  if (response.status === 401) throw new ApiError(401, '登录已过期，请重新登录。');
  if (response.status === 403) throw new ApiError(403, '仅超级管理员可上传安装包。');
  if (response.status === 413) throw new ApiError(413, '安装包超过允许的上传大小限制，请确认文件不超过 256 MiB。');
  let payload: Record<string, unknown>;
  try {
    payload = record(await response.json());
  } catch {
    throw new ApiError(response.status, '暂时无法确认上传结果，请先刷新列表查看草稿是否已生成。');
  }
  if (!response.ok || payload.code !== 0) {
    throw new ApiError(typeof payload.code === 'number' && payload.code !== 0 ? payload.code : response.status,
      typeof payload.message === 'string' ? payload.message : '保存草稿失败，请稍后重试。');
  }
  return releaseFrom(payload.data);
}
export async function setReleasePublication(token: string, id: string, action: ReleaseAction) {
  if (!releaseID.test(id)) throw new ApiError(0, '版本记录无效，请刷新列表后重试。');
  return releaseFrom(await api()(`/settings/releases/${id}/${action}`, { method: 'POST', token }));
}
export async function deleteRelease(token: string, id: string) {
  if (!releaseID.test(id)) throw new ApiError(0, '版本记录无效，请刷新列表后重试。');
  await api()(`/settings/releases/${id}/delete`, { method: 'POST', token });
}
export interface ReleasePushResult {
  releaseId: string;
  version: string;
  total: number;
  pushed: number;
  skipped: number;
}
export async function pushReleaseUpdate(token: string, id: string, deviceIds?: number[]) {
  if (!releaseID.test(id)) throw new ApiError(0, '版本记录无效，请刷新列表后重试。');
  return (await api()(`/settings/releases/${id}/push`, {
    method: 'POST',
    token,
    body: deviceIds ? { deviceIds } : {},
  })) as ReleasePushResult;
}
