import { ENROLLMENT_IMAGE_ID_PATTERN, type ProfileFieldItem } from '../../api/enrollment';

export const MAX_ALLOWED_LOCATIONS = 16;
export const MIN_ACCESS_PASSWORD_LENGTH = 6;
export const MAX_ACCESS_PASSWORD_LENGTH = 20;

export const FIELD_TYPES: Array<{ value: ProfileFieldItem['fieldType']; label: string }> = [
  { value: 'short_text', label: '短文本' },
  { value: 'long_text', label: '长文本' },
  { value: 'richtext', label: '富文本' },
  { value: 'integer', label: '整数' },
  { value: 'decimal', label: '小数' },
  { value: 'single_select', label: '单选' },
  { value: 'multi_select', label: '多选' },
  { value: 'region', label: '省/市地区' },
  { value: 'image', label: '图片' },
];

export const FIELD_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  FIELD_TYPES.map(({ value, label }) => [value, label]),
);

export const BINDING_STATE_META: Record<
  string,
  { label: string; tone: 'positive' | 'warning' | 'destructive' | 'neutral' }
> = {
  enrolled: { label: '已绑定', tone: 'positive' },
  conflict: { label: '标识冲突', tone: 'warning' },
  revoked: { label: '已撤销', tone: 'neutral' },
};

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'access_password.update': '更新接入密码',
  'token.issue': '签发登记码',
  'token.revoke': '撤销登记码',
  'schema.update': '更新登记字段',
  'image.stage': '上传登记图片',
  'device.enroll': '设备登记',
  'device.conflict': '设备冲突',
  'device.revoke': '撤销设备绑定',
  'device.rebind': '重新绑定设备',
  'profile.client_update': '设备更新资料',
  'profile.admin_update': '管理员更新资料',
};

export const ACTOR_TYPE_LABELS: Record<string, string> = {
  admin: '管理员',
  device: '设备',
  token: '接入凭据',
};

export function generateAccessPassword(length = 12): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

export function extractProfileImageIds(profileValues: Record<string, unknown> | undefined): string[] {
  if (!profileValues) return [];
  const ids: string[] = [];
  for (const val of Object.values(profileValues)) {
    if (typeof val === 'string' && ENROLLMENT_IMAGE_ID_PATTERN.test(val)) {
      ids.push(val);
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && ENROLLMENT_IMAGE_ID_PATTERN.test(item)) {
          ids.push(item);
        }
      }
    }
  }
  return Array.from(new Set(ids));
}
