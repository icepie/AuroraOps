export interface LoginInput {
  username: string;
  password: string;
  remember?: boolean;
}

export interface Session {
  id: number;
  username: string;
  token: string;
  expires: number; // Unix seconds (server clock)
  serverTime?: number; // Unix seconds at sign-in
  clockOffsetMs?: number; // serverNowMs - clientNowMs
}

export interface Member {
  id: number;
  username: string;
  realName: string;
  avatar?: string;
  roleKey: string;
  isSuper?: boolean;
  roleId: number;
  permissions: string[];
}

export interface PageData<T> {
  list: T[] | null;
  page: number;
  pageSize: number;
  pageCount: number;
  totalCount: number;
}

export interface Choice {
  label: string;
  value: number;
}

export interface LocationChoice {
  id: number;
  pid: number;
  name: string;
  code?: string;
  type?: string;
  icon?: string;
  path: string;
  label: string;
  value: number;
  children?: LocationChoice[] | null;
}

export interface Device {
  id: number;
  groupId: number;
  groupName?: string;
  locationId?: number;
  departmentId?: number;
  locationName?: string;
  locationPath?: string;
  name: string;
  hostname: string;
  ip: string;
  macAddress: string;
  deviceType: string;
  osName: string;
  architecture: string;
  kernelVersion: string;
  clientVersion: string;
  location: string;
  sort?: number;
  heartbeatAt: string | null;
  monitorReportedAt: string | null;
  remark: string;
  status: number;
  createdAt: string;
  updatedAt: string;
}

export interface DeviceRow extends Device {
  online: boolean;
  groupName: string;
}

export interface DeviceFilters {
  name: string;
  status: '' | '1' | '2';
  groupId: string;
  locationId?: string;
  departmentId?: string;
  delivery?: boolean;
  page: number;
  pageSize: number;
}
