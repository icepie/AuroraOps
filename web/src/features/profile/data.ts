import { ApiError, createApiClient } from '../../api/client';

export type PersonalProfile = { realName: string; email: string; mobile: string };
export type Field = keyof PersonalProfile;
export type ProfilePatch = Partial<PersonalProfile>;
export type PasswordInput = { oldPassword: string; newPassword: string };
export type PasswordField = keyof PasswordInput | 'repeatPassword';

export const profileKey = (sessionID: number) => ['personal-profile', sessionID] as const;
export const profileFields = ['realName', 'email', 'mobile'] as const satisfies readonly Field[];
function parseProfile(value: unknown): PersonalProfile {
  if (!value || typeof value !== 'object') throw new ApiError(0, '服务返回了无法识别的个人资料。');
  const { realName, email, mobile } = value as Record<Field, unknown>;
  if (typeof realName !== 'string' || typeof email !== 'string' || typeof mobile !== 'string') {
    throw new ApiError(0, '服务返回了无法识别的个人资料。');
  }
  return { realName, email, mobile };
}
function api() {
  return createApiClient(window.location.href);
}
export async function readProfile(token: string, signal?: AbortSignal) {
  return parseProfile(await api()('/member/info', { token, signal }));
}

export function profileChanges(before: PersonalProfile, after: PersonalProfile): ProfilePatch {
  const patch: ProfilePatch = {};
  for (const key of profileFields) {
    const next = after[key].trim();
    if (next !== before[key].trim()) patch[key] = next;
  }
  return patch;
}
export function profileIssues(profile: ProfilePatch): Partial<Record<Field, string>> {
  const issues: Partial<Record<Field, string>> = {};
  const name = profile.realName?.trim() ?? '', email = profile.email?.trim() ?? '', phone = profile.mobile?.trim() ?? '';
  if ([...name].length > 64 || /[\x00-\x1f\x7f-\x9f]/.test(name)) issues.realName = '显示名称最多 64 个字符，不含控制字符。';
  if (email && ([...email].length > 128 || !/^[^\s<>@]+@[^\s<>@]+$/.test(email))) issues.email = '请输入有效的邮箱地址。';
  if (phone && (phone.length > 32 || !/^\+?[\d .()\-]+$/.test(phone) || !/^\d{6,18}$/.test(phone.replace(/\D/g, '')))) issues.mobile = '请输入含 6–18 位数字的手机号，可带国际区号。';
  return issues;
}

export async function saveProfile(token: string, patch: ProfilePatch) {
  const body: ProfilePatch = {};
  for (const field of profileFields) if (typeof patch[field] === 'string') body[field] = patch[field].trim();
  if (!Object.keys(body).length) throw new ApiError(0, '没有需要保存的更改。');
  return parseProfile(await api()('/member/profile', { method: 'POST', token, body }));
}

export function passwordIssues(input: PasswordInput & { repeatPassword: string }): Partial<Record<PasswordField, string>> {
  const { oldPassword, newPassword, repeatPassword } = input;
  const issues: Partial<Record<PasswordField, string>> = {};
  if (!oldPassword) issues.oldPassword = '请输入当前密码。';
  const length = [...newPassword].length;
  if (length < 12 || new TextEncoder().encode(newPassword).length > 72) issues.newPassword = '新密码至少 12 个字符，最多 72 字节。';
  else if (newPassword === oldPassword) issues.newPassword = '新密码不能和当前密码相同。';
  else if (/\p{Cc}/u.test(newPassword)) issues.newPassword = '新密码不能包含控制字符。';
  else {
    const groups = [/\p{L}/u, /\p{N}/u, /[\p{P}\p{S}]/u].filter((group) => group.test(newPassword)).length;
    if (groups < (length < 16 ? 3 : 2)) issues.newPassword = '12–15 字符须包含字母、数字、符号三类；16 字符起至少包含两类。';
    else if (new Set([...newPassword].filter((char) => !/\p{White_Space}/u.test(char))).size < 6) issues.newPassword = '新密码须含至少 6 个不同的非空白字符。';
  }
  if (!repeatPassword) issues.repeatPassword = '请再次输入新密码。';
  else if (newPassword !== repeatPassword) issues.repeatPassword = '两次输入的新密码不一致。';
  return issues;
}

export async function replacePassword(token: string, { oldPassword, newPassword }: PasswordInput) {
  const result = await api()<{ reauthenticate?: boolean }>('/member/password', { method: 'POST', token, body: { oldPassword, newPassword } });
  if (result?.reauthenticate !== true) throw new ApiError(0, '未能确认密码修改结果。请重新登录后检查。');
}

// In-memory only: the workspace auth guard and the profile screen may both
// redirect after invalidation. Keep this one-shot notice outside router state.
let passwordChanged = false;
export function markPasswordChanged() { passwordChanged = true; }
export function consumePasswordChanged(): boolean {
  const result = passwordChanged;
  passwordChanged = false;
  return result;
}
