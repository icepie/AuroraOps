import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ApiError, allowsCredentials, createApiClient } from '../src/api/client.ts';
import { deviceId, missing, statusText, timeLabel } from '../src/features/devices/device-model.ts';

test('login uses the same-origin Go JSON API and never follows redirects', async () => {
  const request = createApiClient('https://ops.example/#/login', async (url, options) => {
    assert.equal(url.href, 'https://ops.example/admin/site/accountLogin');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { username: 'fixture', password: 'fixture-only' });
    assert.equal(options.headers['Content-Type'], 'application/json');
    return Response.json({ code: 0, data: { username: 'fixture', token: 'fixture-token' } });
  });
  assert.equal((await request('/site/accountLogin', { method: 'POST', body: { username: 'fixture', password: 'fixture-only' } })).token, 'fixture-token');
});

test('non-HTTP(S) origins cannot pass a password or token to fetch; HTTP/HTTPS origins are eligible', async () => {
  const fail = async () => assert.fail('fetch called on unsafe origin');
  const request = createApiClient('ftp://ops.example:18009/', fail);
  await assert.rejects(() => request('/site/accountLogin', { method: 'POST', body: { password: 'fixture-only' } }), /HTTPS/);
  await assert.rejects(() => request('/opsDevice/list', { token: 'fixture-token' }), /HTTPS/);
  for (const host of ['localhost', '127.0.0.1', '[::1]', '192.168.1.10', 'ops.example']) {
    assert.equal(allowsCredentials(new URL(`http://${host}:8000/`)), true);
  }
  assert.equal(allowsCredentials(new URL('ftp://localhost.example/')), false);
});

test('device queries send Bearer auth and supported pagination/filter names', async () => {
  const controller = new AbortController();
  const request = createApiClient('http://127.0.0.1:8000/', async (url, options) => {
    assert.equal(url.pathname, '/admin/opsDevice/list');
    assert.deepEqual(Object.fromEntries(url.searchParams), { name: 'rack A', status: '1', groupId: '4', page: '2', pageSize: '20' });
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    assert.equal(options.signal, controller.signal);
    return Response.json({ code: 0, data: { list: [], totalCount: 0 } });
  });
  assert.deepEqual(await request('/opsDevice/list', { token: 'fixture-token', query: { name: 'rack A', status: '1', groupId: 4, page: 2, pageSize: 20, unused: '' }, signal: controller.signal }), { list: [], totalCount: 0 });
});

test('Go envelope authorization errors are not treated as HTTP 200 successes', async () => {
  const request = createApiClient('http://localhost/', async () => Response.json({ code: 403, message: '无权访问' }));
  await assert.rejects(() => request('/opsDevice/view', { token: 'fixture-token' }), (error) => error instanceof ApiError && error.code === 403);
});

test('paths cannot escape the /admin API base', async () => {
  const request = createApiClient('https://ops.example/', async () => assert.fail('unsafe route passed to fetch'));
  await assert.rejects(() => request('/../outside', { token: 'fixture-token' }), /API/);
});

test('device labels do not invent data and invalid IDs never reach the detail API', () => {
  assert.equal(deviceId('25'), '25');
  for (const invalid of ['0', '001', '12e4', '9007199254740992', 'device', undefined]) assert.equal(deviceId(invalid), null);
  assert.equal(statusText(1), '启用');
  assert.equal(statusText(2), '停用');
  assert.equal(statusText(42), '未知');
  assert.equal(missing(''), '—');
  assert.equal(timeLabel('invalid'), '—');
});
