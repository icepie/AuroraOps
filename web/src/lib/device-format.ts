/* Shared device identifier validation and display formatting helpers. */

export function deviceId(value: string | undefined): string | null {
  if (!value || !/^[1-9]\d{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) return null;
  return value;
}

export function statusText(value: number): string {
  if (value === 1) return '启用';
  if (value === 2) return '停用';
  return '未知';
}

export function missing(value: string | undefined | null): string {
  return value?.trim() || '—';
}

export function timeLabel(value: string | undefined | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}
