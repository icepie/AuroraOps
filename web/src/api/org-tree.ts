/* Shared organization (department & location) option queries and tree flattening helpers. */
import { createApiClient } from './client';
import type { LocationChoice } from './contracts';

export type Department = {
  value: number;
  label: string;
  icon?: string;
  children?: Department[] | null;
};

type OrgQueryOptions = {
  token: string;
  signal?: AbortSignal;
};

const request = () => createApiClient(window.location.href);

export function getDepartmentOptions(options: OrgQueryOptions) {
  return request()<{ list: Department[] | null }>('/dept/option', options);
}

export function getLocationChoiceOptions(options: OrgQueryOptions) {
  return request()<{ list: LocationChoice[] | null }>('/opsLocation/option', options);
}

export function flattenTree<T extends { children?: T[] | null }>(
  items: T[] | null | undefined,
  depth = 0,
): { item: T; depth: number }[] {
  if (!items?.length || depth > 16) return [];
  return items.flatMap((item) => [{ item, depth }, ...flattenTree(item.children, depth + 1)]);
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
