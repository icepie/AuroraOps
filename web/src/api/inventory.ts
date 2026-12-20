import { createApiClient } from './client';

export interface InventorySnapshot {
  id: number;
  deviceId: number;
  deviceUuid: string;
  snapshotId: string;
  schemaVersion: number;
  trigger: string;
  completeness: 'complete' | 'partial' | 'failed' | string;
  clientCore: string;
  clientGui: string;
  clientVersion: string;
  collectedAt: string;
  receivedAt: string;
  isBaseline: boolean;
  hasChanges: boolean;
  changeSummary: string;
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
}

export interface InventoryObservedItem {
  id: number;
  deviceId: number;
  category: string;
  itemKey: string;
  displayName: string;
  specSummary: string;
  attributesJson?: string;
  source: string;
  quality: 'observed' | 'permission_denied' | 'unsupported' | 'source_conflict' | 'transient_error' | string;
  state: 'active' | 'removed' | string;
  lastSnapshotId: string;
  observedAt: string;
  updatedAt: string;
}

export interface InventoryManualAsset {
  id: number;
  deviceId: number;
  assetType: string;
  uniqueKey?: string;
  assetName: string;
  model?: string;
  remark?: string;
}

export interface InventoryChangeEvent {
  id: number;
  deviceId: number;
  snapshotId: string;
  prevSnapshotId: string;
  category: string;
  itemKey: string;
  changeType: 'added' | 'removed' | 'modified' | string;
  fieldLabel: string;
  beforeValue: string;
  afterValue: string;
  beforeState: 'value' | 'not_collected' | 'none' | 'removed' | string;
  afterState: 'value' | 'not_collected' | 'none' | 'removed' | string;
  source: string;
  occurredAt: string;
}

export interface InventoryChangeBatch {
  deviceId?: number;
  snapshotId: string;
  collectedAt: string;
  receivedAt: string;
  completeness: 'complete' | 'partial' | 'failed' | string;
  isBaseline: boolean;
  changeSummary: string;
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
  events: InventoryChangeEvent[];
}

export interface DeviceInventoryView {
  deviceId: number;
  latestSnapshot: InventorySnapshot | null;
  observedItems: InventoryObservedItem[];
  manualAssets: InventoryManualAsset[];
  changeBatches: InventoryChangeBatch[];
}

function client() {
  return createApiClient(window.location.href);
}

export function getDeviceInventory(token: string, deviceId: string | number, signal?: AbortSignal) {
  return client()<DeviceInventoryView>('/opsAsset/deviceInventory', {
    token,
    signal,
    query: { deviceId: String(deviceId) },
  });
}

export function listInventoryChanges(
  token: string,
  opts: { deviceId?: string | number; locationId?: number; departmentId?: number; keyword?: string; limit?: number } = {},
  signal?: AbortSignal,
) {
  return client()<{ list: InventoryChangeBatch[] }>('/opsAsset/changes', {
    token,
    signal,
    query: {
      deviceId: opts.deviceId !== undefined && opts.deviceId !== '' ? String(opts.deviceId) : undefined,
      locationId: opts.locationId || undefined,
      departmentId: opts.departmentId || undefined,
      name: opts.keyword?.trim() || undefined,
      limit: opts.limit,
    },
  });
}
