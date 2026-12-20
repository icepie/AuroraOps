import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client';
import { Toaster, appToast, defaultToastStore } from '../src/components/bb/toast';
import { notifyExpiredMutation } from '../src/features/settings/mutation-notices';

afterEach(() => appToast.clear());

describe('administration mutation failure notices', () => {
  it('announces session expiry exactly once even when more than one write fails', () => {
    const invalidate = vi.fn();
    notifyExpiredMutation(new ApiError(401, 'backend detail'), invalidate);
    notifyExpiredMutation(new ApiError(401, 'another backend detail'), invalidate);
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(defaultToastStore.getToasts()).toHaveLength(1);
    const html = renderToStaticMarkup(<Toaster ariaLabel="操作通知" />);
    expect(html).toContain('role="alert"');
    expect(html.match(/登录已过期，请重新登录。/g)).toHaveLength(1);
    expect(html).not.toContain('backend detail');
  });

  it('does not duplicate actionable and transient errors that stay beside the form', () => {
    const invalidate = vi.fn();
    for (const error of [new ApiError(0, '离线'), new ApiError(400, '文件无效'), new ApiError(403, '权限不足'), new Error('网络错误')]) {
      notifyExpiredMutation(error, invalidate);
    }
    expect(invalidate).not.toHaveBeenCalled();
    expect(defaultToastStore.getToasts()).toHaveLength(0);
  });
});
