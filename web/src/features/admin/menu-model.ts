import type { Menu } from './data';
import { isKnownCatalogIcon } from '../../components/icon-library';

export const menuIcons = {
  DashboardOutlined: { label: '仪表盘', icon: 'overview' },
  AppstoreOutlined: { label: '应用', icon: 'rows' },
  ClusterOutlined: { label: '设备集群', icon: 'signal' },
  SafetyCertificateOutlined: { label: '权限', icon: 'shield' },
  LinkOutlined: { label: '链接', icon: 'out' },
  FolderOutlined: { label: '目录', icon: 'folder' },
  SettingOutlined: { label: '设置', icon: 'settings' },
  UserOutlined: { label: '用户', icon: 'users' },
  DesktopOutlined: { label: '终端', icon: 'device' },
  FileOutlined: { label: '文档', icon: 'file' },
  BellOutlined: { label: '通知', icon: 'bell' },
  GlobeOutlined: { label: '网站', icon: 'globe' },
} as const;

export type MenuDraft = {
  title: string; name: string; path: string; type: number; pid: number; sort: number; remark: string;
  status: number; permissions: string; icon: string; iconData: string; frameSrc: string;
  isFrame: number; hidden: number; affix: number; keepAlive: number; alwaysShow: number;
};

export function menuDraft(menu: Menu | null, pid = 0): MenuDraft {
  return {
    title: menu?.title ?? '', name: menu?.name ?? '', path: menu?.path ?? '', type: menu?.type ?? 1,
    pid: menu?.pid ?? pid, sort: menu?.sort ?? 10, remark: menu?.remark ?? '', status: menu?.status ?? 1,
    permissions: menu?.permissions ?? '', icon: menu?.icon ?? '', iconData: menu?.iconData ?? '',
    frameSrc: menu?.frameSrc ?? '', isFrame: menu?.isFrame ?? 0, hidden: menu?.hidden ?? 0,
    affix: menu?.affix ?? 0, keepAlive: menu?.keepAlive ?? 0, alwaysShow: menu?.alwaysShow ?? 0,
  };
}

export function validHttpsLink(text: string) {
  if (!/^https:\/\//i.test(text) || text.length > 255 || /[\u0000-\u0020\\]/.test(text)) return false;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function menuPayload(original: Menu | null, draft: MenuDraft) {
  const trim = (value: string) => value.trim();
  const title = trim(draft.title);
  const input = (error: string) => ({ error, value: null } as const);
  if (!title || [...title].length > 64) return input('请输入 1 至 64 个字符的菜单名称。');
  if (!Number.isSafeInteger(draft.sort) || draft.sort < 0 || draft.sort > 999999) return input('排序必须为 0 至 999999 的整数。');
  if ([...trim(draft.remark)].length > 255) return input('备注不能超过 255 个字符。');
  if (draft.icon && draft.iconData && (draft.icon !== original?.icon || draft.iconData !== original?.iconData)) return input('请选择图库图标或上传图标，不能同时使用。');
  const payload: Record<string, string | number> = {
    id: original?.id ?? 0, title, sort: draft.sort, remark: trim(draft.remark), status: original?.protected ? 1 : draft.status,
    hidden: original?.protected ? 0 : draft.hidden, affix: draft.affix, keepAlive: draft.keepAlive, alwaysShow: draft.alwaysShow,
  };
  if (!original || draft.icon !== (original.icon ?? '') || draft.iconData !== (original.iconData ?? '')) {
    if (draft.icon && !isKnownCatalogIcon(draft.icon)) return input('图标无效，请重新选择。');
    if (draft.iconData && !/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(draft.iconData)) return input('图标文件无效。');
    payload.icon = draft.icon;
    payload.iconData = draft.iconData;
  }
  if (original?.builtin || original?.protected) return { error: '', value: payload } as const;

  if (!original && draft.type === 3 && !draft.pid) return input('按钮权限必须放在目录或页面下。');
  const name = trim(draft.name);
  const path = trim(draft.path);
  if (!/^[A-Za-z][a-zA-Z0-9_-]{0,63}$/.test(name) && name !== original?.name) return input('标识需以英文字母开头，后续只能用英文字母、数字、下划线或横线。');
  const pathShape = draft.pid > 0 ? /^[a-z0-9][a-z0-9_-]{0,199}$/ : /^\/?[a-z0-9][a-z0-9_-]{0,198}$/;
  if (draft.type !== 3 && !pathShape.test(path) && path !== original?.path) return input('路径须为单段小写英文、数字、横线或下划线，只有根目录可以带前导斜杠。');
  const href = trim(draft.frameSrc);
  const inheritedInternal = original?.type === 2 && !original.frameSrc && !href;
  if (draft.type === 2 && !inheritedInternal && !validHttpsLink(href)) return input('请输入完整的 HTTPS 链接，且不要在链接里包含账号或密码。');
  if (!original || draft.type !== original.type) payload.type = draft.type;
  if (!original || name !== original.name) payload.name = name;
  if (!original || draft.pid !== original.pid) payload.pid = draft.pid;
  if (draft.type !== 3 && (!original || path !== original.path)) payload.path = path;
  if (draft.type === 2 && !inheritedInternal) {
    payload.frameSrc = href;
    payload.isFrame = draft.isFrame;
  }
  const permissions = trim(draft.permissions);
  if (draft.type === 3 && (!original || permissions !== original.permissions)) payload.permissions = permissions;
  return { error: '', value: payload } as const;
}

type VisibleMenu = { item: Menu; depth: number; hasChildren: boolean };
export function visibleMenus(items: Menu[], search: string, collapsed: ReadonlySet<number>): VisibleMenu[] {
  const term = search.trim().toLocaleLowerCase();
  function visit(nodes: Menu[], depth: number): VisibleMenu[] {
    if (depth > 16) return [];
    return nodes.flatMap((item) => {
      const children = item.children ?? [];
      const matches = [item.title, item.name, item.path, item.permissions].some((part) => part?.toLocaleLowerCase().includes(term));
      const filtered = children.length && (term || !collapsed.has(item.id)) ? visit(children, depth + 1) : [];
      if (term && !matches && filtered.length === 0) return [];
      return [{ item, depth, hasChildren: children.length > 0 }, ...filtered];
    });
  }
  return visit(items, 0);
}

export function validMenuIconFile(file: Pick<File, 'size' | 'type'>) {
  return file.size > 0 && file.size <= 65_536 && ['image/png', 'image/jpeg'].includes(file.type);
}

export async function readMenuIcon(file: File): Promise<string> {
  if (!validMenuIconFile(file)) throw new Error('请上传不超过 64 KiB 的 PNG 或 JPEG 图片。');
  const dataURL = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图标读取失败。'));
    reader.onerror = () => reject(new Error('图标读取失败。'));
    reader.readAsDataURL(file);
  });
  await new Promise<void>((resolve, reject) => {
    const image = new Image();
    image.onload = () => image.naturalWidth > 0 && image.naturalHeight > 0 && image.naturalWidth <= 128 && image.naturalHeight <= 128
      ? resolve() : reject(new Error('图标宽度和高度均不能超过 128 像素。'));
    image.onerror = () => reject(new Error('无法读取此图片。'));
    image.src = dataURL;
  });
  return dataURL;
}
