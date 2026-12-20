import { ApiError } from '../../api/client';
import { appToast } from '../../components/bb/toast';

export function isExpiredMutation(error: unknown): boolean {
  return error instanceof ApiError && error.code === 401;
}

/** The editor unmounts on session expiry, so its inline error would be lost.
 * Other failures remain in context near the fields or action that can fix them.
 */
export function notifyExpiredMutation(error: unknown, invalidate: () => void): void {
  if (!isExpiredMutation(error)) return;
  appToast.warning('登录已过期，请重新登录。', { id: 'settings-session-expired' });
  invalidate();
}
