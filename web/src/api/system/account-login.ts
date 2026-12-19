export interface AccountLoginParams {
  username: string;
  password: string;
}

const insecureLoginMessage = '当前连接不安全，请通过 HTTPS 或本机预览登录';

function isLoopback(url: URL) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export async function requestAccountLogin<T>(
  pageHref: string,
  apiPath: string,
  params: AccountLoginParams,
  doFetch: typeof fetch = fetch
): Promise<T> {
  const page = new URL(pageHref);
  const endpoint = new URL(apiPath, page);
  const local = page.protocol === 'http:' && isLoopback(page) && endpoint.origin === page.origin;

  if (
    (!local && (page.protocol !== 'https:' || endpoint.protocol !== 'https:')) ||
    endpoint.username ||
    endpoint.password
  ) {
    throw new Error(insecureLoginMessage);
  }

  const response = await doFetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: params.username, password: params.password }),
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
  });

  if (!response.ok) {
    throw new Error('登录请求失败，请稍后重试');
  }
  return response.json();
}
