type Method = 'GET' | 'POST';
type RouteId = 'dashboard' | 'devices' | 'users' | 'roles' | 'menus' | 'branding' | 'departments' | 'posts' | 'hardware';
const routes = {
  dashboard: { name: 'dashboard_console', serverPath: '/dashboard/console', path: '/dashboard', title: '运维总览', section: 'overview', api: null },
  devices: { name: 'opsDevice', serverPath: '/ops/device', path: '/devices', title: '设备管理', section: 'operations', api: '/opsDevice/list' },
  hardware: { name: 'opsHardware', serverPath: '/ops/hardware', path: '/ops/hardware', title: '硬件管理', section: 'operations', api: '/opsHardware/overview' },
  users: { name: 'user', serverPath: '/org/user', path: '/org/user', title: '后台用户', section: 'organization', api: '/member/list' },
  departments: { name: 'org_dept', serverPath: '/org/dept', path: '/org/dept', title: '部门管理', section: 'organization', api: '/dept/list' },
  posts: { name: 'org_post', serverPath: '/org/post', path: '/org/post', title: '岗位管理', section: 'organization', api: '/post/list' },
  roles: { name: 'permission_role', serverPath: '/permission/role', path: '/permission/role', title: '角色权限', section: 'permission', api: '/role/list' },
  menus: { name: 'permission_menu', serverPath: '/permission/menu', path: '/permission/menu', title: '菜单权限', section: 'permission', api: '/menu/list' },
  branding: { name: null, serverPath: null, path: '/settings/branding', title: '品牌设置', section: 'settings', api: null },
} as const satisfies Record<RouteId, { name: string | null; serverPath: string | null; path: string; title: string; section: string; api: string | null }>;

export const adminRoutes = routes;
export type AccessRouteId = keyof typeof adminRoutes;
type RegisteredRoute = (typeof adminRoutes)[AccessRouteId];
export type AdminRoute = Omit<RegisteredRoute, 'title'> & { title: string };
export interface AccessModel {
  isSuper: boolean;
  roleId: number | null;
  can(path: string, method?: Method): boolean;
  canRoute(id: AccessRouteId): boolean;
  canDeviceDetail(): boolean;
  navigation: AdminRoute[];
  home: string | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface Grant {
  method?: string;
  path: string;
  scopedWildcard: boolean;
}

function toGrant(value: string): Grant | null {
  let path = value.trim();
  let method: string | undefined;
  const qualified = /^(GET|POST|PUT|DELETE|PATCH|OPTIONS|HEAD|\.\*)\s*:\s*/i.exec(path);
  if (qualified) {
    method = qualified[1].toUpperCase();
    path = path.slice(qualified[0].length);
  }
  if (!path.startsWith('/')) path = '/' + path;
  // Never promote ordinary role-menu rules to the server's super capability.
  if (!/^\/[a-zA-Z0-9/_-]+\*?$/.test(path) || path === '/*') return null;
  const scopedWildcard = path.endsWith('*');
  return { method, scopedWildcard, path: scopedWildcard ? path.slice(0, -1) : path };
}

export function buildAccess(member: unknown, tree: unknown): AccessModel {
  if (!isObject(member) || !Array.isArray(member.permissions) ||
      !member.permissions.every((value) => typeof value === 'string') ||
      !isObject(tree) || !Array.isArray(tree.list)) {
    throw new Error('权限服务返回了无法识别的数据。');
  }
  const superGrant = member.isSuper === true && member.permissions.includes('*');
  const grants = member.permissions.flatMap((value) => {
    const grant = toGrant(value);
    return grant === null ? [] : [grant];
  });
  // GET is the default for page/read checks. Mutation buttons must require POST.
  const can = (path: string, method: Method = 'GET') => /^\/[a-zA-Z0-9/_-]+$/.test(path) &&
    (superGrant || grants.some((grant) =>
      (!grant.method || grant.method === '.*' || grant.method === method) &&
      (grant.scopedWildcard ? path.startsWith(grant.path) : path === grant.path)));

  const visible = new Map<AccessRouteId, string>();
  const allowed = new Set<AccessRouteId>();
  function visit(nodes: unknown[], base = '', depth = 0, ancestorHidden = false) {
    if (depth > 12) return;
    for (const node of nodes) {
      if (!isObject(node) || typeof node.path !== 'string' || !isObject(node.meta) || node.meta.isFrame) continue;
      if (!/^\/?[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(node.path)) continue;
      const path = node.path.startsWith('/') ? node.path : base + '/' + node.path;
      if (base && !path.startsWith(base + '/')) continue;
      const hidden = ancestorHidden || node.meta.hidden === true;
      for (const id of Object.keys(routes) as AccessRouteId[]) {
        const rule = routes[id];
        // Existing installations may retain the historical user menu key.
        const matchesName = node.name === rule.name || (id === 'users' && node.name === 'org_user');
        if (node.meta.type === 2 && matchesName && path === rule.serverPath && (!rule.api || can(rule.api))) {
          allowed.add(id);
          if (!hidden && !visible.has(id)) {
            const title = typeof node.meta.title === 'string' ? node.meta.title.trim().slice(0, 64) : '';
            visible.set(id, title || rule.title);
          }
        }
      }
      if (node.meta.type === 1 && Array.isArray(node.children)) visit(node.children, path, depth + 1, hidden);
    }
  }
  visit(tree.list);
  // Branding has a dedicated admin-only API and does not rely on a synthetic menu record.
  if (superGrant) {
    allowed.add('branding');
    visible.set('branding', routes.branding.title);
  }
  const navigation = [...visible].map(([id, title]) => ({ ...routes[id], title }));
  return {
    isSuper: superGrant,
    roleId: typeof member.roleId === 'number' && Number.isSafeInteger(member.roleId) && member.roleId > 0 ? member.roleId : null,
    can,
    canRoute: (id) => allowed.has(id),
    canDeviceDetail: () => allowed.has('devices') && can('/opsDevice/view'),
    navigation,
    home: navigation[0]?.path ?? null,
  };
}

export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || /[\\#\u0000-\u0020]/.test(value)) return '/';
  const path = value.split('?')[0];
  return Object.values(routes).some((route) => path === route.path || path === route.serverPath) ||
    /^\/devices\/[1-9][0-9]*$/.test(path) ? value : '/';
}
