import { afterEach, expect, it, vi } from 'vitest';
import { flatten, grants, message, saveGrants, toggleGrant } from '../src/features/admin/data';

afterEach(() => vi.unstubAllGlobals());

it('preserves hidden grants and does not grant other menu IDs when explicitly selecting a child', () => {
  const current = new Set([99, 10]);
  const next = toggleGrant(current, 12, true);
  expect([...current]).toEqual([99, 10]);
  expect([...next]).toEqual([99, 10, 12]);
  expect([...toggleGrant(next, 10, false)]).toEqual([99, 12]);
  expect(flatten([{ value: 10, label: '目录', children: [{ value: 12, label: '菜单' }] }]).map(({item, depth}) => [item.value, depth])).toEqual([[10, 0], [12, 1]]);
});

it('reads grants for the selected role and submits only its explicit changed selection', async () => {
  vi.stubGlobal('window', { location: { href: 'https://example.test/#/permission/role' } });
  const doFetch = vi.fn<typeof fetch>().mockImplementationOnce(async () => Response.json({ code: 0, data: { menuIds: [99] } }))
    .mockImplementationOnce(async () => Response.json({ code: 0, data: null }));
  vi.stubGlobal('fetch', doFetch);
  const result = await grants({ token: 'test-token' }, 20);
  await saveGrants('test-token', 20, [...toggleGrant(new Set(result.menuIds), 12, true)]);
  const [[getUrl, getReq], [postUrl, postReq]] = doFetch.mock.calls;
  expect(String(getUrl)).toBe('https://example.test/admin/role/getPermissions?id=20');
  expect(getReq).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer test-token' } });
  expect(String(postUrl)).toBe('https://example.test/admin/role/updatePermissions');
  expect(postReq).toMatchObject({ method: 'POST', body: '{"id":20,"menuIds":[99,12]}' });
});

it('reports a backend prohibition without treating it as a successful grant or changing sessions', async () => {
  vi.stubGlobal('window', { location: { href: 'https://example.test/' } });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 403, message: '没有访问权限' })));
  await expect(saveGrants('test-token', 20, [])).rejects.toMatchObject({ code: 403 });
  try {
    await saveGrants('test-token', 20, []);
  } catch (error) {
    expect(message(error, '失败')).toBe('当前账号没有执行此操作的权限。');
  }
});
