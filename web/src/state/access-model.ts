type Method = 'GET' | 'POST';
type RouteId =
  | 'dashboard'
  | 'devices'
  | 'deviceScan'
  | 'deviceDesktop'
  | 'deviceTerminal'
  | 'deviceFiles'
  | 'deviceBatch'
  | 'deviceSchedule'
  | 'deviceWallpaper'
  | 'deviceSoftware'
  | 'serverFiles'
  | 'deviceChat'
  | 'opsAgent'
  | 'deviceControlSettings'
  | 'deviceTelemetry'
  | 'users'
  | 'roles'
  | 'menus'
  | 'branding'
  | 'departments'
  | 'posts'
  | 'hardware'
  | 'assetOverview'
  | 'assetLedger'
  | 'assetPeripherals'
  | 'assetChanges'
  | 'locations'
  | 'online'
  | 'monitor'
  | 'monitorLogs'
  | 'accessSettings'
  | 'agentSettings'
  | 'releases'
  | 'loginAppearance'
  | 'deviceEnrollment';
const routes = {
  dashboard: { name: 'dashboard_console', serverPath: '/dashboard/console', path: '/dashboard', title: '运维总览', section: 'overview', api: null },
  devices: { name: 'opsDevice', serverPath: '/ops/device', path: '/devices', title: '设备列表', section: 'devices', api: '/opsDevice/list' },
  deviceScan: { name: 'opsDeviceScan', serverPath: '/ops/scan', path: '/ops/scan', title: '设备扫描', section: 'devices', api: '/opsDevice/list' },
  locations: { name: 'opsLocation', serverPath: '/ops/location', path: '/ops/location', title: '位置管理', section: 'devices', api: '/opsLocation/list' },
  deviceDesktop: { name: 'opsDeviceDesktop', serverPath: '/ops/desktop', path: '/ops/desktop', title: '桌面控制', section: 'control', api: '/opsDevice/view' },
  deviceTerminal: { name: 'opsDeviceTerminal', serverPath: '/ops/terminal', path: '/ops/terminal', title: '终端控制', section: 'control', api: '/opsDevice/view' },
  deviceFiles: { name: 'opsDeviceFiles', serverPath: '/ops/files', path: '/ops/files', title: '文件管理', section: 'control', api: '/opsDevice/view' },
  deviceTelemetry: { name: 'opsDeviceTelemetry', serverPath: '/ops/telemetry', path: '/ops/telemetry', title: '性能监控', section: 'control', api: '/opsDevice/view' },
  deviceChat: { name: 'opsChat', serverPath: '/ops/chat', path: '/ops/chat', title: '协助与消息', section: 'control', api: '/opsChat/conversations' },
  opsAgent: { name: 'opsAgent', serverPath: '/ops/agent', path: '/ops/agent', title: '智能体', section: 'control', api: '/opsAgent/status' },
  deviceBatch: { name: 'opsDeviceBatch', serverPath: '/ops/batch', path: '/ops/batch', title: '批量控制', section: 'delivery', api: '/opsDevice/list' },
  deviceSoftware: { name: 'opsDeviceSoftware', serverPath: '/ops/software', path: '/ops/software', title: '软件下发', section: 'delivery', api: '/opsSoftware/packages' },
  deviceSchedule: { name: 'opsSchedule', serverPath: '/ops/schedule', path: '/ops/schedule', title: '定时任务', section: 'delivery', api: '/opsSchedule/list' },
  deviceWallpaper: { name: 'opsWallpaper', serverPath: '/ops/wallpaper', path: '/ops/wallpaper', title: '壁纸设置', section: 'delivery', api: '/opsDevice/list' },
  serverFiles: { name: 'opsServerFiles', serverPath: '/ops/server-files', path: '/ops/server-files', title: '服务端文件', section: 'delivery', api: '/serverFiles/list' },
  deviceControlSettings: { name: 'opsControlSettings', serverPath: '/ops/control-settings', path: '/ops/control-settings', title: '控制偏好', section: 'settings', api: '/opsDevice/list' },
  hardware: { name: 'opsHardware', serverPath: '/ops/hardware', path: '/ops/hardware', title: '硬件资产', section: 'devices', api: '/opsHardware/overview' },
  assetOverview: { name: 'assetOverview', serverPath: '/assets/overview', path: '/assets/overview', title: '资产总览', section: 'assets', api: '/opsHardware/overview' },
  assetLedger: { name: 'assetLedger', serverPath: '/assets/ledger', path: '/assets/ledger', title: '资产台账', section: 'assets', api: '/opsAsset/unified' },
  assetPeripherals: { name: 'assetPeripherals', serverPath: '/assets/peripherals', path: '/assets/peripherals', title: '外设与部件', section: 'assets', api: '/opsAsset/items' },
  assetChanges: { name: 'assetChanges', serverPath: '/assets/changes', path: '/assets/changes', title: '变更审计', section: 'assets', api: '/opsAsset/changes' },
  users: { name: 'user', serverPath: '/org/user', path: '/org/user', title: '后台用户', section: 'organization', api: '/member/list' },
  departments: { name: 'org_dept', serverPath: '/org/dept', path: '/org/dept', title: '部门管理', section: 'organization', api: '/dept/list' },
  posts: { name: 'org_post', serverPath: '/org/post', path: '/org/post', title: '岗位管理', section: 'organization', api: '/post/list' },
  roles: { name: 'permission_role', serverPath: '/permission/role', path: '/permission/role', title: '角色权限', section: 'organization', api: '/role/list' },
  menus: { name: 'permission_menu', serverPath: '/permission/menu', path: '/permission/menu', title: '菜单权限', section: 'organization', api: '/menu/list' },
  online: { name: 'monitor_online', serverPath: '/monitor/online', path: '/monitor/online', title: '在线用户', section: 'monitor', api: '/monitor/online' },
  monitor: { name: 'monitor_serve_monitor', serverPath: '/monitor/serve_monitor', path: '/monitor/service', title: '服务监控', section: 'monitor', api: '/monitor/service' },
  monitorLogs: { name: 'monitor_logs', serverPath: '/monitor/logs', path: '/monitor/logs', title: '日志中心', section: 'monitor', api: '/monitor/logs' },
  deviceEnrollment: { name: 'settings_enrollment', serverPath: '/settings/enrollment', path: '/settings/enrollment', title: '设备注册信息', section: 'settings', api: '/enrollment/tokens' },
  agentSettings: { name: null, serverPath: null, path: '/settings/agent', title: '智能体配置', section: 'settings', api: null },
  accessSettings: { name: null, serverPath: null, path: '/settings/access', title: '访问入口', section: 'settings', api: null },
  releases: { name: null, serverPath: null, path: '/settings/releases', title: '客户端发布', section: 'settings', api: null },
  loginAppearance: { name: null, serverPath: null, path: '/settings/login-appearance', title: '登录页外观', section: 'settings', api: null },
  branding: { name: null, serverPath: null, path: '/settings/branding', title: '品牌设置', section: 'settings', api: null },
} as const satisfies Record<RouteId, { name: string | null; serverPath: string | null; path: string; title: string; section: string; api: string | null }>;

export const adminRoutes = routes;
export type AccessRouteId = keyof typeof adminRoutes;
type RegisteredRoute = (typeof adminRoutes)[AccessRouteId];
export type AdminRoute = Omit<RegisteredRoute, 'title'> & { title: string; icon?: string; iconData?: string };
export type CustomNavigation = { id: number; title: string; directory: string; url: string; embed: boolean; icon?: string; iconData?: string };
function menuIcon(meta: Record<string, unknown>) {
  return {
    icon: typeof meta.icon === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(meta.icon) ? meta.icon : undefined,
    iconData: typeof meta.iconData === 'string' && meta.iconData.length <= 160_000 &&
      /^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(meta.iconData) ? meta.iconData : undefined,
  };
}
function menuURL(value: unknown) {
  if (typeof value !== 'string' || value.length > 255 || /[\s\\]/.test(value)) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}
export interface AccessModel {
  isSuper: boolean;
  roleId: number | null;
  can(path: string, method?: Method): boolean;
  canRoute(id: AccessRouteId): boolean;
  canDeviceDetail(): boolean;
  navigation: AdminRoute[];
  customNavigation: CustomNavigation[];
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

  const visible = new Map<AccessRouteId, { title: string; icon?: string; iconData?: string }>();
  const customNavigation: CustomNavigation[] = [];
  const customIds = new Set<number>();
  const allowed = new Set<AccessRouteId>();
  function visit(nodes: unknown[], base = '', depth = 0, ancestorHidden = false, directory = '') {
    if (depth > 12) return;
    for (const node of nodes) {
      if (!isObject(node) || typeof node.path !== 'string' || !isObject(node.meta)) continue;
      if (!/^\/?[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(node.path)) continue;
      const path = node.path.startsWith('/') ? node.path : base + '/' + node.path;
      if (base && !path.startsWith(base + '/')) continue;
      const hidden = ancestorHidden || node.meta.hidden === true;
      const title = typeof node.meta.title === 'string' ? node.meta.title.trim().slice(0, 64) : '';
      const link = menuURL(node.meta.frameSrc);
      if (link || node.meta.isFrame) {
        const id = node.id;
        if (link && title && !hidden && node.meta.type === 2 && typeof id === 'number' &&
            Number.isSafeInteger(id) && id > 0 && !customIds.has(id)) {
          customIds.add(id);
          customNavigation.push({ id, title, directory, url: link, embed: node.meta.isFrame === true, ...menuIcon(node.meta) });
        }
        continue;
      }
      for (const id of Object.keys(routes) as AccessRouteId[]) {
        const rule = routes[id];
        // Existing installations may retain the historical user menu key.
        const matchesName = node.name === rule.name || (id === 'users' && node.name === 'org_user');
        if (node.meta.type === 2 && matchesName && path === rule.serverPath && (!rule.api || can(rule.api))) {
          allowed.add(id);
          // Never show legacy deviceBatch in sidebar navigation (replaced by standalone deviceSchedule + deviceWallpaper).
          if (!hidden && id !== 'deviceBatch' && !visible.has(id)) {
            visible.set(id, { title: title || rule.title, ...menuIcon(node.meta) });
          }
        }
      }
      if (node.meta.type === 1 && Array.isArray(node.children)) visit(node.children, path, depth + 1, hidden, title ? [directory, title].filter(Boolean).join(' / ') : directory);
    }
  }
  visit(tree.list);
  // Backward compatibility: roles granted devices + batch power/exec retain /ops/batch access
  // even before explicitly assigning the new opsDeviceBatch menu item.
  if (
    allowed.has('devices') &&
    (can('/opsDevice/batchPower', 'POST') || can('/opsDevice/batchExec', 'POST'))
  ) {
    allowed.add('deviceBatch');
    allowed.add('deviceSchedule');
    if (!visible.has('deviceSchedule')) visible.set('deviceSchedule', { title: routes.deviceSchedule.title });
    allowed.add('deviceWallpaper');
    if (!visible.has('deviceWallpaper')) visible.set('deviceWallpaper', { title: routes.deviceWallpaper.title });
    allowed.add('deviceSoftware');
    visible.set('deviceSoftware', { title: routes.deviceSoftware.title });
  }
  if (superGrant) {
    allowed.add('opsAgent');
    if (!visible.has('opsAgent')) visible.set('opsAgent', { title: routes.opsAgent.title });
    allowed.add('deviceSchedule');
    if (!visible.has('deviceSchedule')) visible.set('deviceSchedule', { title: routes.deviceSchedule.title });
    allowed.add('deviceWallpaper');
    if (!visible.has('deviceWallpaper')) visible.set('deviceWallpaper', { title: routes.deviceWallpaper.title });
    allowed.add('deviceSoftware');
    visible.set('deviceSoftware', { title: routes.deviceSoftware.title });
    allowed.add('serverFiles');
    visible.set('serverFiles', { title: routes.serverFiles.title });
  }
  // Branding has a dedicated admin-only API and does not rely on a synthetic menu record.
  if (superGrant) {
    for (const id of ['agentSettings', 'branding', 'accessSettings', 'releases', 'loginAppearance'] as const) {
      allowed.add(id);
      visible.set(id, { title: routes[id].title });
    }
  }
  const navigation = [...visible].map(([id, details]) => ({ ...routes[id], ...details }));
  return {
    isSuper: superGrant,
    roleId: typeof member.roleId === 'number' && Number.isSafeInteger(member.roleId) && member.roleId > 0 ? member.roleId : null,
    can,
    canRoute: (id) => allowed.has(id),
    canDeviceDetail: () => allowed.has('devices') && can('/opsDevice/view'),
    navigation,
    customNavigation,
    home: navigation[0]?.path ?? (customNavigation.some((item) => item.embed) ? '/links/' + customNavigation.find((item) => item.embed)!.id : null),
  };
}

export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || /[\\#\u0000-\u0020]/.test(value)) return '/';
  const path = value.split('?')[0];
  if (path === '/account/settings' || path === '/ops/batch' || path === '/ops/schedule' || path === '/ops/wallpaper' || path === '/ops/software' || path === '/ops/control-settings') return value;
  return Object.values(routes).some((route) => path === route.path || path === route.serverPath) ||
    /^\/(?:devices|links)\/[1-9][0-9]*$/.test(path) ? value : '/';
}
