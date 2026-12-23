import type { LocationChoice } from '../../../api/contracts';
import type { Department } from '../../../features/admin/data';

export type ScopeTab = 'location' | 'department';
export type DeviceOnlineFilter = 'all' | 'online' | 'offline';
export type DevicePlatformFilter = 'all' | 'windows' | 'linux' | 'kylin' | 'uos' | 'macos';

export interface DeviceFilterValue {
  locationId: string;
  departmentId: string;
  online: DeviceOnlineFilter;
  platform: DevicePlatformFilter;
  keyword: string;
}

export const DEFAULT_DEVICE_FILTER_VALUE: DeviceFilterValue = {
  locationId: '',
  departmentId: '',
  online: 'all',
  platform: 'all',
  keyword: '',
};

export interface DeviceFilterFeatures {
  scopeToggle?: boolean;
  keyword?: boolean;
  online?: boolean;
  platform?: boolean;
}

export interface ActiveFilterChip {
  key: string;
  label: string;
  onRemove: () => void;
}

export interface ScopeTreeNode {
  id: string;
  label: string;
  icon?: string;
  type?: string;
  children: ScopeTreeNode[];
}

export function toLocationTree(items: LocationChoice[] | null | undefined): ScopeTreeNode[] {
  return (items ?? []).map((item) => ({
    id: String(item.value),
    label: item.label || item.name,
    icon: item.icon,
    type: item.type,
    children: toLocationTree(item.children),
  }));
}

export function toDepartmentTree(items: Department[] | null | undefined): ScopeTreeNode[] {
  return (items ?? []).map((item) => ({
    id: String(item.value),
    label: item.label,
    icon: item.icon,
    children: toDepartmentTree(item.children),
  }));
}

export function filterScopeTree(nodes: ScopeTreeNode[], keyword: string): ScopeTreeNode[] {
  const q = keyword.trim().toLocaleLowerCase();
  if (!q) return nodes;
  return nodes.flatMap((node) => {
    const matchedChildren = filterScopeTree(node.children, q);
    if (node.label.toLocaleLowerCase().includes(q) || matchedChildren.length > 0) {
      return [{ ...node, children: matchedChildren }];
    }
    return [];
  });
}

export function findScopeLabel(nodes: ScopeTreeNode[], targetId: string): string {
  if (!targetId) return '';
  for (const node of nodes) {
    if (node.id === targetId) return node.label;
    const hit = findScopeLabel(node.children, targetId);
    if (hit) return hit;
  }
  return '';
}

export const ONLINE_FILTER_LABELS: Record<DeviceOnlineFilter, string> = {
  all: '全部状态',
  online: '在线',
  offline: '离线',
};

export const PLATFORM_FILTER_LABELS: Record<DevicePlatformFilter, string> = {
  all: '全部系统',
  windows: 'Windows',
  linux: 'Linux',
  kylin: '银河麒麟',
  uos: '统信 UOS',
  macos: 'macOS',
};
