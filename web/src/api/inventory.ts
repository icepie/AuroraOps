import { createApiClient } from './client';
import type { PageData } from './contracts';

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

export type AssetLifecycleStatus = 'in_use' | 'idle' | 'maintenance' | 'loaned' | 'retired';

export const LIFECYCLE_STATUS_OPTIONS: Array<{
  value: AssetLifecycleStatus;
  label: string;
  tone: 'positive' | 'neutral' | 'warning' | 'info' | 'destructive';
}> = [
  { value: 'in_use', label: '在用', tone: 'positive' },
  { value: 'idle', label: '闲置', tone: 'neutral' },
  { value: 'maintenance', label: '维修中', tone: 'warning' },
  { value: 'loaned', label: '借出', tone: 'info' },
  { value: 'retired', label: '已报废', tone: 'destructive' },
];

export const LIFECYCLE_STATUS_META: Record<
  string,
  { label: string; tone: 'positive' | 'neutral' | 'warning' | 'info' | 'destructive' }
> = Object.fromEntries(LIFECYCLE_STATUS_OPTIONS.map((o) => [o.value, { label: o.label, tone: o.tone }]));

export interface ObservedItemRow extends InventoryObservedItem {
  deviceName: string;
  hostname: string;
  ip: string;
  locationId: number;
  locationPath: string;
  departmentId: number;
  subCategory?: string;
  serialNo?: string;
  isVirtual?: boolean;
  linkedAssetId?: number;
  linkedAssetCode?: string;
  linkedLifecycleStatus?: string;
  linkedDeviceId?: number;
  linkedDeviceName?: string;
  ownershipMismatch?: boolean;
}

export interface InventoryManualAsset {
  id: number;
  deviceId: number;
  departmentId?: number;
  locationId?: number;
  assetCode?: string;
  assetType: string;
  uniqueKey?: string;
  observedItemKey?: string;
  assetName: string;
  brand?: string;
  model?: string;
  serialNo?: string;
  specification?: string;
  custodian?: string;
  lifecycleStatus?: AssetLifecycleStatus | string;
  isPrimary?: boolean;
  supplier?: string;
  purchasePrice?: number;
  purchaseDate?: string;
  warrantyExpireAt?: string;
  source?: string;
  sort?: number;
  remark?: string;
  status?: number;
  createdAt?: string;
  updatedAt?: string;
  deviceName?: string;
  locationPath?: string;
}

export interface UnifiedAssetRow {
  rowKey: string;
  recordKind: 'device' | 'standalone';
  enrolled: boolean;
  assetId: number;
  assetCode: string;
  assetName: string;
  assetType: string;
  lifecycleStatus: AssetLifecycleStatus | string;
  isPrimary: boolean;
  observedItemKey?: string;
  brand: string;
  model: string;
  serialNo: string;
  specification: string;
  custodian: string;
  supplier: string;
  purchasePrice: number;
  purchaseDate: string;
  warrantyExpireAt: string;
  source: string;
  remark: string;
  deviceId: number;
  deviceName: string;
  hostname: string;
  ip: string;
  online?: boolean;
  osName: string;
  architecture: string;
  departmentId: number;
  locationId: number;
  locationName: string;
  locationPath: string;
  cpu: string;
  gpu: string;
  memory: string;
  disk: string;
  peripheralsSummary: string;
  peripheralCount: number;
  completeness: string;
  lastCollectedAt?: string | null;
  unackedChangeCount: number;
  attachedAssetCount: number;
  updatedAt: string;
}

export interface EnrollDevicesResult {
  total: number;
  created: number;
  skipped: number;
  items: Array<{
    deviceId: number;
    deviceName: string;
    assetId?: number;
    assetCode?: string;
    status: 'created' | 'skipped' | 'not_found' | string;
    message: string;
  }>;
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
  ackStatus?: 'unacked' | 'acked' | string;
  ackedBy?: string;
  ackedAt?: string | null;
  ackNote?: string;
}

export interface InventoryChangeBatch {
  deviceId?: number;
  deviceName?: string;
  snapshotId: string;
  collectedAt: string;
  receivedAt: string;
  completeness: 'complete' | 'partial' | 'failed' | string;
  isBaseline: boolean;
  changeSummary: string;
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
  unackedCount?: number;
  events: InventoryChangeEvent[];
}

export interface DeviceInventoryView {
  deviceId: number;
  latestSnapshot: InventorySnapshot | null;
  observedItems: InventoryObservedItem[];
  manualAssets: InventoryManualAsset[];
  changeBatches: InventoryChangeBatch[];
}

export interface HardwareSummary {
  deviceTotal: number;
  onlineCount: number;
  collectedCount: number;
  completeCount: number;
  partialCount: number;
  uncollectedCount: number;
  enrolledDeviceCount?: number;
  unenrolledDeviceCount?: number;
  standaloneAssetCount?: number;
  registeredPeripheralCount?: number;
  totalPhysicalCores: number;
  totalLogicalCores: number;
  totalMemoryBytes: number;
  totalDiskBytes: number;
  totalGpuCount: number;
  usbStorageCount: number;
  printerCount: number;
  opticalDriveCount: number;
  usbDeviceCount: number;
  unackedChangeCount: number;
  manualAssetCount: number;
  expiringWarrantyCount: number;
  expiredWarrantyCount: number;
  archDistribution: Record<string, number>;
  lifecycleDistribution?: Record<string, number>;
  assetTypeDistribution?: Record<string, number>;
}

export interface BatchCollectItemResult {
  deviceId: number;
  deviceName: string;
  ok: boolean;
  code: string;
  message: string;
  snapshotId?: string;
  completeness?: string;
  hasChanges?: boolean;
  changeSummary?: string;
}

export interface BatchCollectResponse {
  total: number;
  succeeded: number;
  failed: number;
  results: BatchCollectItemResult[];
}

export interface SnapshotDiffItem {
  category: string;
  itemKey: string;
  displayName: string;
  diffType: 'added' | 'removed' | 'modified' | 'unchanged' | string;
  beforeValue: string;
  afterValue: string;
  source: string;
}

export interface SnapshotDiffResult {
  deviceId: number;
  fromSnapshot: InventorySnapshot;
  toSnapshot: InventorySnapshot;
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
  unchangedCount: number;
  items: SnapshotDiffItem[];
}

export const INVENTORY_CATEGORY_LABELS: Record<string, string> = {
  os: '操作系统',
  motherboard: '主板与 BIOS',
  cpu: '处理器',
  gpu: '显卡',
  memory_os: 'OS 可见内存',
  memory_physical: '物理安装内存',
  disk: '物理磁盘',
  nic: '网络适配器',
  monitor: '显示器',
  optical_drive: '光驱 (CD/DVD)',
  printer: '打印机',
  usb_storage: 'U 盘 / 移动存储',
  usb_device: 'USB 外设',
};

export const USB_SUBCATEGORY_LABELS: Record<string, string> = {
  usb_storage: 'U 盘 / 移动存储',
  printer: 'USB 打印机',
  optical: 'USB 光驱',
  smartcard: '智能卡 / UKey',
  mtp_ptp: '手机 / MTP 传输',
  usb_network: '便携网卡 / 共享热点',
  bluetooth: '蓝牙外设',
  camera: '摄像头 / 影像',
  audio: '音频 / 耳麦',
  hid: '键鼠 / HID',
  hub: 'USB 集线器',
  wireless: '无线 / 蓝牙',
  other: '其他 USB 外设',
};

export const MANUAL_ASSET_TYPES = [
  { value: 'host', label: '主机 / 整机' },
  { value: 'monitor', label: '显示器' },
  { value: 'printer', label: '打印机 / 复合机' },
  { value: 'optical_drive', label: '光驱 / 刻录机' },
  { value: 'usb_storage', label: 'U 盘 / 移动硬盘' },
  { value: 'peripheral', label: '外设 / UKey / 扫描仪' },
  { value: 'network', label: '网络设备' },
  { value: 'other', label: '其他资产' },
] as const;

export function formatCapacityBytes(bytes: number | undefined | null): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  const formatted = val >= 100 || idx === 0 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2);
  return `${formatted.replace(/\.0+$/, '')} ${units[idx]}`;
}

export function warrantyState(expireAt?: string): 'none' | 'expired' | 'expiring' | 'valid' {
  const s = (expireAt ?? '').trim().slice(0, 10);
  if (s.length < 10) return 'none';
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const soon = new Date(now.getTime() + 30 * 86400_000).toISOString().slice(0, 10);
  if (s < today) return 'expired';
  if (s <= soon) return 'expiring';
  return 'valid';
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
  opts: {
    deviceId?: string | number;
    locationId?: number;
    departmentId?: number;
    keyword?: string;
    ackStatus?: string;
    limit?: number;
  } = {},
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
      ackStatus: opts.ackStatus || undefined,
      limit: opts.limit,
    },
  });
}

export function getHardwareSummary(
  token: string,
  opts: { locationId?: number; departmentId?: number; deviceId?: number; keyword?: string } = {},
  signal?: AbortSignal,
) {
  return client()<HardwareSummary>('/opsHardware/summary', {
    token,
    signal,
    query: {
      locationId: opts.locationId || undefined,
      departmentId: opts.departmentId || undefined,
      deviceId: opts.deviceId || undefined,
      name: opts.keyword?.trim() || undefined,
    },
  });
}

export function listHardwareItems(
  token: string,
  opts: {
    category?: string;
    subCategory?: string;
    quality?: string;
    keyword?: string;
    includeVirtual?: boolean;
    locationId?: number;
    departmentId?: number;
    deviceId?: number;
    page?: number;
    pageSize?: number;
  } = {},
  signal?: AbortSignal,
) {
  return client()<PageData<ObservedItemRow>>('/opsAsset/items', {
    token,
    signal,
    query: {
      category: opts.category || undefined,
      subCategory: opts.subCategory || undefined,
      quality: opts.quality || undefined,
      keyword: opts.keyword?.trim() || undefined,
      includeVirtual: opts.includeVirtual ? '1' : undefined,
      locationId: opts.locationId || undefined,
      departmentId: opts.departmentId || undefined,
      deviceId: opts.deviceId || undefined,
      page: opts.page ?? 1,
      pageSize: opts.pageSize ?? 20,
    },
  });
}

export function triggerInventoryCollect(token: string, ids: number[]) {
  return client()<BatchCollectResponse>('/opsAsset/collect', {
    token,
    method: 'POST',
    body: { ids },
  });
}

export function ackInventoryChanges(
  token: string,
  payload: {
    eventIds?: number[];
    deviceId?: number;
    snapshotId?: string;
    batches?: Array<{ deviceId: number; snapshotId: string }>;
    note?: string;
  },
) {
  return client()<{ updated: number }>('/opsAsset/changes/ack', {
    token,
    method: 'POST',
    body: payload,
  });
}

export function listUnifiedAssets(
  token: string,
  opts: {
    recordKind?: 'all' | 'device' | 'standalone' | 'unenrolled';
    lifecycleStatus?: string;
    assetType?: string;
    warrantyStatus?: string;
    locationId?: number;
    departmentId?: number;
    deviceId?: number;
    keyword?: string;
    onlineOnly?: boolean;
    hasUnacked?: boolean;
    hasPeripherals?: boolean;
    page?: number;
    pageSize?: number;
  } = {},
  signal?: AbortSignal,
) {
  return client()<PageData<UnifiedAssetRow>>('/opsAsset/unified', {
    token,
    signal,
    query: {
      recordKind: opts.recordKind && opts.recordKind !== 'all' ? opts.recordKind : undefined,
      lifecycleStatus: opts.lifecycleStatus && opts.lifecycleStatus !== 'all' ? opts.lifecycleStatus : undefined,
      assetType: opts.assetType && opts.assetType !== 'all' ? opts.assetType : undefined,
      warrantyStatus: opts.warrantyStatus && opts.warrantyStatus !== 'all' ? opts.warrantyStatus : undefined,
      locationId: opts.locationId || undefined,
      departmentId: opts.departmentId || undefined,
      deviceId: opts.deviceId || undefined,
      keyword: opts.keyword?.trim() || undefined,
      onlineOnly: opts.onlineOnly ? '1' : undefined,
      hasUnacked: opts.hasUnacked ? '1' : undefined,
      hasPeripherals: opts.hasPeripherals ? '1' : undefined,
      page: opts.page ?? 1,
      pageSize: opts.pageSize ?? 20,
    },
  });
}

export function enrollDevicesToAssets(
  token: string,
  payload: { deviceIds: number[]; codePrefix?: string; custodian?: string; lifecycleStatus?: string },
) {
  return client()<EnrollDevicesResult>('/opsAsset/enrollDevices', {
    token,
    method: 'POST',
    body: payload,
  });
}

export interface EnrollObservedItemResult {
  id: number;
  assetCode: string;
  created: boolean;
  conflict?: boolean;
  transferred?: boolean;
  existingDeviceId?: number;
  existingDeviceName?: string;
  previousDeviceId?: number;
  previousDeviceName?: string;
}

export function enrollObservedItemToAsset(
  token: string,
  payload: {
    deviceId: number;
    itemKey: string;
    assetCode?: string;
    assetName?: string;
    custodian?: string;
    lifecycleStatus?: string;
    remark?: string;
    transfer?: boolean;
  },
) {
  return client()<EnrollObservedItemResult>('/opsAsset/enrollItem', {
    token,
    method: 'POST',
    body: payload,
  });
}

export function batchUpdateAssets(
  token: string,
  payload: {
    assetIds: number[];
    lifecycleStatus?: string;
    custodian?: string;
    locationId?: number;
    departmentId?: number;
  },
) {
  return client()<{ updated: number }>('/opsAsset/batchUpdate', {
    token,
    method: 'POST',
    body: payload,
  });
}

export function listDeviceSnapshots(token: string, deviceId: number, limit = 30, signal?: AbortSignal) {
  return client()<{ list: InventorySnapshot[] }>('/opsAsset/snapshots', {
    token,
    signal,
    query: { deviceId: String(deviceId), limit },
  });
}

export function diffDeviceSnapshots(
  token: string,
  deviceId: number,
  from: string,
  to: string,
  signal?: AbortSignal,
) {
  return client()<SnapshotDiffResult>('/opsAsset/snapshotDiff', {
    token,
    signal,
    query: { deviceId: String(deviceId), from, to },
  });
}

export function listManualAssets(
  token: string,
  opts: {
    locationId?: number;
    departmentId?: number;
    deviceId?: number;
    assetType?: string;
    warrantyStatus?: string;
    keyword?: string;
    page?: number;
    pageSize?: number;
  } = {},
  signal?: AbortSignal,
) {
  return client()<PageData<InventoryManualAsset>>('/opsAsset/list', {
    token,
    signal,
    query: {
      locationId: opts.locationId || undefined,
      departmentId: opts.departmentId || undefined,
      deviceId: opts.deviceId || undefined,
      assetType: opts.assetType && opts.assetType !== 'all' ? opts.assetType : undefined,
      warrantyStatus: opts.warrantyStatus && opts.warrantyStatus !== 'all' ? opts.warrantyStatus : undefined,
      keyword: opts.keyword?.trim() || undefined,
      page: opts.page ?? 1,
      pageSize: opts.pageSize ?? 20,
    },
  });
}

export function saveManualAsset(token: string, asset: Partial<InventoryManualAsset> & { assetName: string }) {
  return client()<{ id: number }>('/opsAsset/edit', {
    token,
    method: 'POST',
    body: asset,
  });
}

export function deleteManualAsset(token: string, id: number) {
  return client()<null>('/opsAsset/delete', {
    token,
    method: 'POST',
    body: { id },
  });
}

export function setManualAssetStatus(token: string, id: number, status: 1 | 2) {
  return client()<null>('/opsAsset/status', {
    token,
    method: 'POST',
    body: { id, status },
  });
}

// ---------- Peripheral Access Control APIs ----------

export type PeripheralControlMode = 'audit_only' | 'read_only' | 'whitelist_only' | 'block_all';

export interface PeripheralControlRule {
  category: string;
  mode: PeripheralControlMode;
}

export interface PeripheralControlPolicy {
  scopeType: 'global' | 'location' | 'department' | 'device';
  scopeId: number;
  inherited: boolean;
  enabled: boolean;
  preferKylinKsc: boolean;
  rules: PeripheralControlRule[];
  updatedBy?: string;
  updatedAt?: string;
}

export interface PeripheralWhitelistItem {
  id: number;
  category: string;
  label: string;
  vid: string;
  pid: string;
  serialNo: string;
  scopeType: 'global' | 'location' | 'department' | 'device';
  scopeId: number;
  enabled: boolean;
  expiresAt?: string | null;
  remark?: string;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PeripheralTempAllow {
  id: number;
  deviceId: number;
  deviceName?: string;
  categories: string[];
  reason: string;
  expiresAt: string;
  createdBy?: string;
  createdAt?: string;
}

export interface PeripheralAuditEvent {
  id: number;
  deviceId: number;
  deviceName: string;
  hostname: string;
  ip: string;
  action: 'plugged' | 'unplugged' | 'blocked' | 'readonly' | 'allowed' | 'temp_allowed' | string;
  category: string;
  displayName: string;
  vid: string;
  pid: string;
  serialNo: string;
  policyMode: string;
  engine: string;
  message: string;
  occurredAt: string;
}

export interface PeripheralControlSummary {
  discoveredPeripherals: number;
  mismatchCount: number;
  whitelistCount: number;
  blocked24hCount: number;
  tempAllowActiveCount: number;
  strictPolicyCount: number;
}

export function getPeripheralControlSummary(token: string, signal?: AbortSignal) {
  return client()<PeripheralControlSummary>('/opsAsset/peripheralControl/summary', { token, signal });
}

export function getPeripheralControlPolicy(
  token: string,
  scopeType: 'global' | 'location' | 'department' | 'device',
  scopeId = 0,
  signal?: AbortSignal,
) {
  return client()<PeripheralControlPolicy>('/opsAsset/peripheralControl/policy', {
    token,
    signal,
    query: { scopeType, scopeId: String(scopeId) },
  });
}

export function savePeripheralControlPolicy(
  token: string,
  payload: {
    scopeType: 'global' | 'location' | 'department' | 'device';
    scopeId: number;
    enabled: boolean;
    preferKylinKsc: boolean;
    rules: PeripheralControlRule[];
    trialDeviceIds?: number[];
  },
) {
  return client()<{ policy: PeripheralControlPolicy; affectedOnline: number; pushedCount: number }>(
    '/opsAsset/peripheralControl/policy',
    {
      token,
      method: 'POST',
      body: payload,
    },
  );
}

export function listPeripheralWhitelist(
  token: string,
  opts: { category?: string; keyword?: string } = {},
  signal?: AbortSignal,
) {
  return client()<{ list: PeripheralWhitelistItem[] }>('/opsAsset/peripheralControl/whitelist', {
    token,
    signal,
    query: {
      category: opts.category && opts.category !== 'all' ? opts.category : undefined,
      keyword: opts.keyword?.trim() || undefined,
    },
  });
}

export function savePeripheralWhitelist(
  token: string,
  payload: Partial<PeripheralWhitelistItem> & { category: string; label: string },
) {
  return client()<PeripheralWhitelistItem>('/opsAsset/peripheralControl/whitelist', {
    token,
    method: 'POST',
    body: payload,
  });
}

export function deletePeripheralWhitelist(token: string, id: number) {
  return client()<{ deleted: boolean }>('/opsAsset/peripheralControl/whitelist/delete', {
    token,
    method: 'POST',
    body: { id },
  });
}

export function listPeripheralTempAllows(token: string, signal?: AbortSignal) {
  return client()<{ list: PeripheralTempAllow[] }>('/opsAsset/peripheralControl/tempAllow', {
    token,
    signal,
  });
}

export function grantPeripheralTempAllow(
  token: string,
  payload: { deviceId: number; durationMinutes: number; categories?: string[]; reason?: string },
) {
  return client()<PeripheralTempAllow>('/opsAsset/peripheralControl/tempAllow', {
    token,
    method: 'POST',
    body: payload,
  });
}

export function revokePeripheralTempAllow(token: string, payload: { id?: number; deviceId?: number }) {
  return client()<{ revoked: boolean }>('/opsAsset/peripheralControl/tempAllow/revoke', {
    token,
    method: 'POST',
    body: payload,
  });
}

export function listPeripheralEvents(
  token: string,
  opts: {
    action?: string;
    category?: string;
    keyword?: string;
    deviceId?: number;
    locationId?: number;
    departmentId?: number;
    limit?: number;
  } = {},
  signal?: AbortSignal,
) {
  return client()<{ list: PeripheralAuditEvent[] }>('/opsAsset/peripheralControl/events', {
    token,
    signal,
    query: {
      action: opts.action && opts.action !== 'all' ? opts.action : undefined,
      category: opts.category && opts.category !== 'all' ? opts.category : undefined,
      keyword: opts.keyword?.trim() || undefined,
      deviceId: opts.deviceId || undefined,
      locationId: opts.locationId || undefined,
      departmentId: opts.departmentId || undefined,
      limit: opts.limit,
    },
  });
}
