/* Shared query/permission feedback components and 401 session-expiry handler. */
import { useEffect } from 'react';
import { ApiError } from '../../api/client';
import { Feedback } from '../ui';
import { useSession } from '../../state/session';

export function apiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === 403) return '当前账号没有执行此操作的权限。';
    if (error.code < 500) return error.message;
  }
  return fallback;
}

export function Unavailable() {
  return <Feedback title="没有访问权限">如需操作此页面，请联系管理员。</Feedback>;
}

export function Failed({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <Feedback title="操作未完成" retry={retry}>
      {apiErrorMessage(error, '请求失败，请稍后重试。')}
    </Feedback>
  );
}

export function useExpired(...errors: unknown[]) {
  const { invalidate } = useSession();
  const expired = errors.some((error) => error instanceof ApiError && error.code === 401);
  useEffect(() => {
    if (expired) invalidate();
  }, [expired, invalidate]);
}
