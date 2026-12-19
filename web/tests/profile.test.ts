import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumePasswordChanged, markPasswordChanged, passwordIssues, profileChanges, profileIssues, readProfile, replacePassword, saveProfile } from '../src/features/profile/data';

const profile = { realName: '管理员', email: 'test@example.test', mobile: '+86 138 0013 8000' };
afterEach(() => vi.unstubAllGlobals());

describe('personal profile validation', () => {
  it('only edits changed personal fields and supports clearing', () => {
    expect(profileChanges(profile, { ...profile, email: ' ', realName: ' 管理员 ' })).toEqual({ email: '' });
    expect(profileChanges(profile, profile)).toEqual({});
  });

  it('accepts valid fields and reports invalid contact information', () => {
    expect(profileIssues(profile)).toEqual({});
    expect(profileIssues({ realName: '猫'.repeat(65), email: 'Name <a@b>', mobile: '+86 1234 and text' })).toMatchObject({
      realName: expect.any(String), email: expect.any(String), mobile: expect.any(String),
    });
  });
});

describe('password change validation', () => {
  it('makes the re-login notice available exactly once without retaining credentials', () => {
    expect(consumePasswordChanged()).toBe(false);
    markPasswordChanged();
    expect(consumePasswordChanged()).toBe(true);
    expect(consumePasswordChanged()).toBe(false);
  });
  const entry = { oldPassword: 'old-only', newPassword: 'Strong-Password-100', repeatPassword: 'Strong-Password-100' };
  it('requires existing password, matching confirmation, reasonable length and a different password', () => {
    expect(passwordIssues(entry)).toEqual({});
    expect(passwordIssues({ ...entry, oldPassword: '' }).oldPassword).toBeTruthy();
    expect(passwordIssues({ ...entry, repeatPassword: 'something-else' }).repeatPassword).toBeTruthy();
    expect(passwordIssues({ ...entry, oldPassword: entry.newPassword }).newPassword).toBeTruthy();
    expect(passwordIssues({ ...entry, newPassword: '你好'.repeat(13) }).newPassword).toBeTruthy();
  });
});

describe('personal account API', () => {
  function context() {
    vi.stubGlobal('window', { location: { href: 'https://ops.example.test/console/#/account/profile' } });
    const send = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => Response.json({
      code: 0, data: String(_url).endsWith('/password') ? { reauthenticate: true } : { ...profile, roleId: 1, method: options?.method },
    }));
    vi.stubGlobal('fetch', send);
    return send;
  }
  it('uses same-origin bearer APIs with an explicit personal-fields allowlist', async () => {
    const send = context();
    await expect(readProfile('local-token')).resolves.toEqual(profile);
    await saveProfile('local-token', { realName: ' 修改 ', email: '', ...{ roleId: 42 } });
    await replacePassword('local-token', { oldPassword: 'old', newPassword: 'independent-new', ...{ repeatPassword: 'never sent' } });
    expect(send.mock.calls.map(([url]) => String(url))).toEqual([
      'https://ops.example.test/admin/member/info',
      'https://ops.example.test/admin/member/profile',
      'https://ops.example.test/admin/member/password',
    ]);
    expect(send.mock.calls[1][1]).toMatchObject({
      headers: { Authorization: 'Bearer local-token' }, credentials: 'same-origin', redirect: 'error',
      body: JSON.stringify({ realName: '修改', email: '' }),
    });
    expect(send.mock.calls[2][1]?.body).toBe(JSON.stringify({ oldPassword: 'old', newPassword: 'independent-new' }));
  });
  it('requires an explicit session-rotation result', async () => {
    const send = context();
    send.mockResolvedValue(Response.json({ code: 0, data: { reauthenticate: false } }));
    await expect(replacePassword('token', { oldPassword: 'old', newPassword: 'new' })).rejects.toThrow(/未能确认/);
  });
});
