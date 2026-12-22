export class ApiError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

type QueryValue = string | number | undefined;
type RequestOptions = {
  method?: 'GET' | 'POST';
  query?: Record<string, QueryValue>;
  body?: object;
  token?: string;
  signal?: AbortSignal;
  entryPath?: string;
};

type Envelope<T> = { code: number; message?: string; data?: T };

export function allowsCredentials(page: URL): boolean {
  return page.protocol === 'https:' ||
    (page.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(page.hostname));
}

export function createApiClient(pageHref: string, doFetch: typeof fetch = fetch) {
  const page = new URL(pageHref);
  return async function request<T>(path: `/${string}`, options: RequestOptions = {}): Promise<T> {
    const method = options.method ?? 'GET';
    if ((options.token || method === 'POST') && !allowsCredentials(page)) {
      throw new ApiError(0, '需要 HTTPS 或本机预览才能安全提交登录信息。');
    }

    const url = new URL('/admin' + path, page);
    if (url.origin !== page.origin || !url.pathname.startsWith('/admin/') || url.hash) {
      throw new ApiError(0, '无效的 API 地址。');
    }
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== '' && value !== undefined) url.searchParams.set(key, String(value));
    }
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.body && !isFormData) headers['Content-Type'] = 'application/json';
    if (options.entryPath && /^\/[a-z][a-z0-9-]{1,47}$/.test(options.entryPath)) headers['X-Aurora-Entry'] = options.entryPath;

    let response: Response;
    try {
      response = await doFetch(url, {
        method,
        headers,
        body: options.body === undefined ? undefined : isFormData ? (options.body as FormData) : JSON.stringify(options.body),
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw new ApiError(0, '无法连接 AuroraOps 服务，请检查网络后重试。');
    }
    if (!response.ok) {
      let errMessage = response.status === 401 ? '会话已失效，请重新登录。' : '服务请求失败，请稍后重试。';
      try {
        const errBody = (await response.json()) as Partial<Envelope<unknown>>;
        if (typeof errBody?.message === 'string' && errBody.message.trim()) {
          errMessage = errBody.message;
        }
      } catch {
        // Ignore non-JSON error bodies and keep default message.
      }
      throw new ApiError(response.status, errMessage);
    }
    let data: Envelope<T>;
    try {
      data = await response.json();
    } catch {
      throw new ApiError(0, '服务返回了无法识别的响应。');
    }
    if (typeof data?.code !== 'number') throw new ApiError(0, '服务返回了无法识别的响应。');
    if (data.code !== 0) throw new ApiError(data.code, data.message || '请求未完成。');
    return data.data as T;
  };
}
