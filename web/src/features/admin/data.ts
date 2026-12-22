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
  id: number; title: string; name: string; path: string; type: number; status: number; sort: number; remark: string;
  permissions: string; builtin?: boolean; protected?: boolean; pid?: number; icon?: string; iconData?: string;
  frameSrc?: string; isFrame?: number; hidden?: number; affix?: number; keepAlive?: number; alwaysShow?: number; children?: Menu[] | null;
};
export type DeptRecord = { id: number; pid: number; name: string; code: string; type: string; icon?: string; leader: string; phone: string; email: string; level: number; tree: string; sort: number; status: number };
export type PostRecord = { id: number; name: string; code: string; remark: string; sort: number; status: number };
export type HardwareRecord = {
  deviceId: number; deviceName: string; hostname: string; ip: string;
  online?: boolean;
  departmentId?: number; locationId?: number; locationName?: string; locationPath?: string;
  osName: string; architecture: string; cpu: string; gpu: string; memory: string; disk: string;
  motherboard?: string; nic?: string; monitor?: string;
  peripheralsSummary?: string; peripheralCount?: number;
  completeness?: string; lastCollectedAt?: string | null;
  unackedChangeCount?: number; manualAssetCount?: number;
};
export type Department = { value: number; label: string; icon?: string; children?: Department[] | null };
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
export type AccountStatus = 1 | 2;
export type AccountFilters = { username: string; roleId: number; deptId: number; status?: AccountStatus; email?: string; mobile?: string };
export const accounts = (o: Options, page: number, filters: AccountFilters, pageSize = 20) =>
  read<PageData<Account>>('/member/list', o, {
    page, pageSize, username: filters.username.trim(),
    ...(filters.roleId > 0 ? { roleId: filters.roleId } : {}),
    ...(filters.deptId > 0 ? { deptId: filters.deptId } : {}),
    ...(filters.status === 1 || filters.status === 2 ? { status: filters.status } : {}),
    email: filters.email?.trim() ?? '', mobile: filters.mobile?.trim() ?? '',
  });
export const deptRecords = (o: Options) => read<{ list: DeptRecord[] | null }>('/dept/list', o);
export const postRecords = (o: Options, page: number) => read<PageData<PostRecord>>('/post/list', o, { page, pageSize: 20 });
export const hardwareRecords = (o: Options, page: number, name: string, locationId = 0, departmentId = 0, deviceId = 0) =>
  read<PageData<HardwareRecord>>('/opsHardware/overview', o, {
    page,
    pageSize: 20,
    name: name.trim(),
    ...(locationId > 0 ? { locationId } : {}),
    ...(departmentId > 0 ? { departmentId } : {}),
    ...(deviceId > 0 ? { deviceId } : {}),
  });
export const saveDept = (token: string, draft: DeptRecord) => write('/dept/edit', token, draft);
export const deleteDept = (token: string, id: number) => write('/dept/delete', token, { id });
export const savePost = (token: string, draft: PostRecord) => write('/post/edit', token, draft);

export function menuEditPayload(original: Menu, fields: Pick<Menu, 'title' | 'sort' | 'remark' | 'status'>) {
  // Go saves the complete row; preserve routing, policy, timestamps and all imported metadata.
  const payload = { ...original };
  delete payload.children;
  return { ...payload, ...fields, title: fields.title.trim() };
}
export const saveMenu = (token: string, menu: Menu, fields: Pick<Menu, 'title' | 'sort' | 'remark' | 'status'>) =>
  write('/menu/edit', token, menuEditPayload(menu, fields));
export const writeMenu = (token: string, draft: object) => write('/menu/edit', token, draft);
export const removeMenu = (token: string, id: number) => write('/menu/delete', token, { id });
export const departments = (o: Options) => read<{ list: Department[] | null }>('/dept/option', o);
export const deleteRole = (token: string, id: number) => write('/role/delete', token, { id });
export const deletePost = (token: string, id: number) => write('/post/delete', token, { id });
export const setAccountStatus = (token: string, id: number, status: AccountStatus) => write('/member/status', token, { id, status });
export const deleteAccount = (token: string, id: number) => write('/member/delete', token, { id });
export const saveRole = (token: string, role: Role) => write('/role/edit', token, role);
export const saveAccount = (token: string, account: Account, password: string) =>
  write('/member/edit', token, { ...account, password });
export const saveGrants = (token: string, id: number, menuIds: number[], expectedMenuIds?: number[]) =>
  write('/role/updatePermissions', token, { id, menuIds, ...(expectedMenuIds === undefined ? {} : { expectedMenuIds }) });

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

export function departmentRows(rows: DeptRecord[]) {
  const seen = new Set<number>();
  const byParent = new Map<number, DeptRecord[]>();
  for (const row of rows) byParent.set(row.pid, [...(byParent.get(row.pid) ?? []), row]);
  const result: { row: DeptRecord; depth: number; orphan: boolean }[] = [];
  function add(row: DeptRecord, depth: number, orphan: boolean) {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    result.push({ row, depth, orphan });
    for (const child of byParent.get(row.id) ?? []) add(child, depth + 1, orphan);
  }
  for (const root of byParent.get(0) ?? []) add(root, 0, false);
  for (const missing of rows) add(missing, 0, true);
  return result;
}

export function adminCapabilities(access: { isSuper: boolean; roleId: number | null; can(path: string, method?: 'GET' | 'POST'): boolean }, targetRoleId?: number) {
  const { can, isSuper, roleId } = access;
  return {
    editAccount: can('/member/list') && can('/role/list') && isSuper && can('/member/edit', 'POST'),
    deleteAccount: can('/member/list') && isSuper && can('/member/delete', 'POST'),
    deleteRole: can('/role/list') && isSuper && can('/role/delete', 'POST'),
    editRole: can('/role/list') && isSuper && can('/role/edit', 'POST'),
    readGrants: can('/role/list') && can('/role/getPermissions') && can('/menu/list'),
    writeGrants: can('/role/list') && can('/role/getPermissions') && can('/menu/list') && isSuper &&
      can('/role/updatePermissions', 'POST') && roleId !== null && targetRoleId !== undefined && targetRoleId !== roleId,
    editMenu: can('/menu/list') && isSuper && can('/menu/edit', 'POST'),
  };
}

export function sameGrantSet(left: ReadonlySet<number>, right: ReadonlySet<number>) {
  return left.size === right.size && [...left].every((id) => right.has(id));
}

export function grantDiff(base: ReadonlySet<number>, next: ReadonlySet<number>) {
  return {
    added: [...next].filter((id) => !base.has(id)).sort((a,b) => a-b),
    removed: [...base].filter((id) => !next.has(id)).sort((a,b) => a-b),
  };
}

export function mayToggleAccountStatus(access: { isSuper: boolean; can(path: string, method?: 'GET' | 'POST'): boolean }, actorId: number, target: Pick<Account, 'id' | 'status'>) {
  return actorId !== target.id && target.id > 0 && (target.status === 1 || target.status === 2) &&
    access.isSuper && access.can('/member/list', 'GET') && access.can('/member/status', 'POST');
}
