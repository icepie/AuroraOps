import { ApiError, createApiClient } from '../../api/client';
import type { PageData } from '../../api/contracts';

export type Role = {
  id: number; name: string; key: string; dataScope: number; customDept: string; pid: number;
  remark: string; sort: number; status: number;
};
export type Account = {
  id: number; username: string; realName: string; roleId: number; deptId: number; status: number;
  avatar: string; sex: number; email: string; mobile: string; remark: string;
};
export type Menu = {
  id: number; title: string; name: string; path: string; type: number; status: number;
  permissions: string; children?: Menu[] | null;
};
export type Department = { value: number; label: string; children?: Department[] | null };
type Options = { token: string; signal?: AbortSignal };
const request = () => createApiClient(window.location.href);
const read = <T>(path: `/${string}`, o: Options, query?: Record<string, number | string>) =>
  request()<T>(path, { ...o, query });
const write = (path: `/${string}`, token: string, body: object) =>
  request()<unknown>(path, { method: 'POST', token, body });

export const roles = (o: Options, page: number, pageSize = 20) =>
  read<PageData<Role>>('/role/list', o, { page, pageSize });
export const listAllRoles = async (o: Options) => {
  const first = await roles(o, 1, 200);
  const items = [...(first.list ?? [])];
  for (let page = 2; page <= first.pageCount; page++) items.push(...((await roles(o, page, 200)).list ?? []));
  return items;
};
export const menus = (o: Options) => read<{ list: Menu[] | null }>('/menu/list', o);
export const grants = (o: Options, id: number) => read<{ menuIds: number[] | null }>('/role/getPermissions', o, { id });
export const accounts = (o: Options, page: number, username: string) =>
  read<PageData<Account>>('/member/list', o, { page, pageSize: 20, username });
export const departments = (o: Options) => read<{ list: Department[] | null }>('/dept/option', o);
export const saveRole = (token: string, role: Role) => write('/role/edit', token, role);
export const saveAccount = (token: string, account: Account, password: string) =>
  write('/member/edit', token, { ...account, password });
export const saveGrants = (token: string, id: number, menuIds: number[]) =>
  write('/role/updatePermissions', token, { id, menuIds });

export function flatten<T extends { children?: T[] | null }>(items: T[] | null | undefined, depth = 0): { item: T; depth: number }[] {
  return (items ?? []).flatMap((item) => [{ item, depth }, ...flatten(item.children, depth + 1)]);
}

export function message(error: unknown, fallback: string) {
  if (error instanceof ApiError) {
    if (error.code === 403) return '当前账号没有执行此操作的权限。';
    if (error.code < 500) return error.message;
  }
  return fallback;
}

// Preserve unlisted, disabled, or hidden grants unless the operator explicitly changes that ID.
export function toggleGrant(current: ReadonlySet<number>, id: number, checked: boolean) {
  const next = new Set(current);
  if (checked) next.add(id);
  else next.delete(id);
  return next;
}
