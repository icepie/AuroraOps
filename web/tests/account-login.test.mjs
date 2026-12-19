import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestAccountLogin } from '../src/api/system/account-login.ts';

const credentials = { username: 'test', password: 'mock-password!' };
const response = { code: 0, data: { token: 'test-token' } };

test('HTTPS login sends the Go JSON contract without following redirects', async () => {
  const transport = async (url, opts) => {
    assert.equal(url.href, 'https://preview.example/admin/site/accountLogin');
    assert.equal(opts.method, 'POST');
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(opts.body), credentials);
    return Response.json(response);
  };
  assert.deepEqual(
    await requestAccountLogin(
      'https://preview.example/#/login',
      '/admin/site/accountLogin',
      { ...credentials, unused: 'ignored' },
      transport
    ),
    response
  );
});

test('loopback permits only the same origin', async () => {
  const transport = async () => Response.json(response);
  assert.deepEqual(
    await requestAccountLogin(
      'http://127.0.0.1:18002/',
      '/admin/site/accountLogin',
      credentials,
      transport
    ),
    response
  );
  await assert.rejects(
    requestAccountLogin(
      'http://127.0.0.1:18002/',
      'http://127.0.0.1:18003/admin/site/accountLogin',
      credentials,
      transport
    ),
    /HTTPS/
  );
});

test('does not send passwords from public HTTP pages or to HTTP APIs', async () => {
  const stop = async () => {
    assert.fail('insecure credential request was sent');
  };
  for (const [page, api] of [
    ['http://preview.example:18009/', '/admin/site/accountLogin'],
    ['http://preview.example:18009/', 'https://api.example/admin/site/accountLogin'],
    ['https://preview.example/', 'http://api.example/admin/site/accountLogin'],
    ['https://preview.example/', 'https://user@api.example/admin/site/accountLogin'],
  ]) {
    await assert.rejects(requestAccountLogin(page, api, credentials, stop), /HTTPS/);
  }
});
