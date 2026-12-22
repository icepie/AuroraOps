import { createApiClient } from '../../api/client';
import type { LocationChoice } from '../../api/contracts';

export type LocationType = '' | 'campus' | 'building' | 'floor' | 'room' | 'rack' | 'area';

export const locationTypeOptions: { value: LocationType; label: string }[] = [
  { value: '', label: '未指定类型' },
  { value: 'campus', label: '园区' },
  { value: 'building', label: '楼宇' },
  { value: 'floor', label: '楼层' },
  { value: 'room', label: '机房/房间' },
  { value: 'rack', label: '机柜' },
  { value: 'area', label: '区域' },
];

export const locationTypeLabels: Record<Exclude<LocationType, ''>, string> = {
  campus: '园区',
  building: '楼宇',
  floor: '楼层',
  room: '机房/房间',
  rack: '机柜',
  area: '区域',
};

export const maxLocationDepth = 8;

export interface LocationNode {
  id: number;
  pid: number;
  name: string;
  code: string;
  type: LocationType | string;
  icon?: string;
  address: string;
  level: number;
  tree: string;
  sort: number;
  remark: string;
  status: number;
  path: string;
  childCount: number;
  deviceCount: number;
  assetCount: number;
  orphan?: boolean;
  children?: LocationNode[] | null;
}

export interface LocationDraft {
  id: number;
  pid: number;
  name: string;
  code: string;
  type: LocationType;
  icon: string;
  address: string;
  sort: number;
  remark: string;
  status: number;
}

export interface LocationFilterState {
  keyword: string;
  type: '' | Exclude<LocationType, ''>;
  status: '' | '1' | '2';
}

type Options = { token: string; signal?: AbortSignal };

const request = () => createApiClient(window.location.href);

export const locationTree = (o: Options) =>
  request()<{ list: LocationNode[] | null }>('/opsLocation/list', o);

export const locationOptions = (o: Options) =>
  request()<{ list: LocationChoice[] | null }>('/opsLocation/option', o);

export const saveLocation = (token: string, payload: LocationDraft) =>
  request()<{ id: number }>('/opsLocation/edit', { method: 'POST', token, body: payload });

export const deleteLocation = (token: string, id: number) =>
  request()<null>('/opsLocation/delete', { method: 'POST', token, body: { id } });

export function normalizeLocationType(value: string | undefined): LocationType {
  switch (value) {
    case 'campus':
    case 'building':
    case 'floor':
    case 'room':
    case 'rack':
    case 'area':
      return value;
    default:
      return '';
  }
}

export function locationTypeLabel(value: string | undefined): string {
  const normalized = normalizeLocationType(value);
  return normalized ? locationTypeLabels[normalized] : '—';
}

export function newLocationDraft(pid = 0): LocationDraft {
  return {
    id: 0,
    pid,
    name: '',
    code: '',
    type: '',
    icon: '',
    address: '',
    sort: 10,
    remark: '',
    status: 1,
  };
}

export function toLocationDraft(node: LocationNode): LocationDraft {
  return {
    id: node.id,
    pid: node.pid,
    name: node.name,
    code: node.code,
    type: normalizeLocationType(node.type),
    icon: node.icon ?? '',
    address: node.address,
    sort: node.sort,
    remark: node.remark,
    status: node.status,
  };
}

export function flattenLocationTree(
  nodes: LocationNode[] | null | undefined,
  depth = 0,
): { node: LocationNode; depth: number }[] {
  if (!nodes?.length || depth > 16) return [];
  return nodes.flatMap((node) => [
    { node, depth },
    ...flattenLocationTree(node.children, depth + 1),
  ]);
}

export function flattenLocationChoices(
  nodes: LocationChoice[] | null | undefined,
  depth = 0,
): { item: LocationChoice; depth: number }[] {
  if (!nodes?.length || depth > 16) return [];
  return nodes.flatMap((item) => [
    { item, depth },
    ...flattenLocationChoices(item.children, depth + 1),
  ]);
}

export function countLocationNodes(nodes: LocationNode[] | null | undefined): number {
  return flattenLocationTree(nodes).length;
}

/** Collects targetId and all descendant IDs to prevent cyclic parent selection. */
export function collectDescendantIds(
  nodes: LocationNode[] | null | undefined,
  targetId: number,
): Set<number> {
  const excluded = new Set<number>();
  if (targetId <= 0 || !nodes?.length) return excluded;

  function collectSubtree(subtree: LocationNode[] | null | undefined, depth = 0) {
    if (!subtree?.length || depth > 16) return;
    for (const child of subtree) {
      if (excluded.has(child.id)) continue;
      excluded.add(child.id);
      collectSubtree(child.children, depth + 1);
    }
  }

  function search(list: LocationNode[] | null | undefined, depth = 0): boolean {
    if (!list?.length || depth > 16) return false;
    for (const node of list) {
      if (node.id === targetId) {
        excluded.add(node.id);
        collectSubtree(node.children, depth + 1);
        return true;
      }
      if (search(node.children, depth + 1)) return true;
    }
    return false;
  }

  search(nodes);
  return excluded;
}

export interface ParentOption {
  id: number;
  label: string;
  path: string;
  depth: number;
  disabled?: boolean;
}

/**
 * Returns selectable parent choices for create/edit dialogs:
 * - Excludes the editing node itself and all of its descendants (cycle prevention)
 * - Excludes nodes whose depth would push the moved node / subtree past maxLocationDepth
 * - Excludes orphan nodes so cycles cannot be propagated
 */
export function parentOptionsForLocation(
  nodes: LocationNode[] | null | undefined,
  editingId: number,
): ParentOption[] {
  const excluded = collectDescendantIds(nodes, editingId);
  const subtreeHeight = editingId > 0 ? findSubtreeHeight(nodes, editingId) : 0;
  const maxParentDepth = maxLocationDepth - 1 - subtreeHeight; // 0-based depth of parent

  const options: ParentOption[] = [];
  for (const { node, depth } of flattenLocationTree(nodes)) {
    if (excluded.has(node.id)) continue;
    if (node.orphan) continue;
    if (depth >= maxParentDepth) continue;
    options.push({
      id: node.id,
      label: `${'　'.repeat(depth)}${node.name}${node.code ? ` (${node.code})` : ''}${node.status !== 1 ? '（停用）' : ''}`,
      path: node.path || node.name,
      depth,
    });
  }
  return options;
}

function findSubtreeHeight(nodes: LocationNode[] | null | undefined, targetId: number): number {
  function height(node: LocationNode, seen: Set<number>): number {
    let max = 0;
    for (const child of node.children ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      const h = 1 + height(child, seen);
      if (h > max) max = h;
    }
    return max;
  }

  function find(list: LocationNode[] | null | undefined, depth = 0): LocationNode | null {
    if (!list?.length || depth > 16) return null;
    for (const node of list) {
      if (node.id === targetId) return node;
      const nested = find(node.children, depth + 1);
      if (nested) return nested;
    }
    return null;
  }

  const found = find(nodes);
  return found ? height(found, new Set([found.id])) : 0;
}

/**
 * Filters a location tree by keyword, type, and status while keeping ancestor nodes
 * of any matching descendant so DataTable's getSubRows tree preserves full context.
 */
export function filterLocationTree(
  nodes: LocationNode[] | null | undefined,
  filter: LocationFilterState,
): LocationNode[] {
  if (!nodes?.length) return [];
  const term = filter.keyword.trim().toLocaleLowerCase();
  const hasFilter = Boolean(term || filter.type || filter.status);
  if (!hasFilter) return nodes;

  function matchesSelf(node: LocationNode): boolean {
    if (filter.type && node.type !== filter.type) return false;
    if (filter.status && String(node.status) !== filter.status) return false;
    if (!term) return true;
    return [node.name, node.code, node.address, node.remark, node.path].some((field) =>
      field?.toLocaleLowerCase().includes(term),
    );
  }

  function visit(list: LocationNode[], depth = 0): LocationNode[] {
    if (depth > 16) return [];
    const out: LocationNode[] = [];
    for (const node of list) {
      const matchedChildren = node.children?.length ? visit(node.children, depth + 1) : [];
      if (matchesSelf(node) || matchedChildren.length > 0) {
        out.push({
          ...node,
          children: matchedChildren.length > 0 ? matchedChildren : undefined,
        });
      }
    }
    return out;
  }

  return visit(nodes);
}

export function locationDeleteBlockers(node: LocationNode): string[] {
  const blockers: string[] = [];
  const children = Math.max(node.childCount ?? 0, node.children?.length ?? 0);
  if (children > 0) blockers.push(`${children} 个下级位置`);
  if (node.deviceCount > 0) blockers.push(`${node.deviceCount} 台关联设备`);
  if (node.assetCount > 0) blockers.push(`${node.assetCount} 项关联资产`);
  return blockers;
}

export function validateLocationDraft(
  draft: LocationDraft,
  nodes: LocationNode[] | null | undefined,
): string {
  const name = draft.name.trim();
  if (!name) return '位置名称不能为空。';
  if ([...name].length > 64) return '位置名称不能超过 64 个字符。';
  if ([...draft.code.trim()].length > 64) return '位置编码不能超过 64 个字符。';
  if ([...draft.address.trim()].length > 255) return '物理地址不能超过 255 个字符。';
  if ([...draft.remark.trim()].length > 255) return '备注不能超过 255 个字符。';
  if (!Number.isSafeInteger(draft.sort) || draft.sort < 0 || draft.sort > 999999) {
    return '排序必须为 0 至 999999 的整数。';
  }
  if (draft.id > 0) {
    if (draft.pid === draft.id) return '上级位置不能是自身。';
    const excluded = collectDescendantIds(nodes, draft.id);
    if (draft.pid > 0 && excluded.has(draft.pid)) {
      return '不能将位置移动到自身或其下级位置下。';
    }
  }
  return '';
}
