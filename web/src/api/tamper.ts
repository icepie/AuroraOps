import { createApiClient } from './client';

export interface TamperPolicyData {
  enabled: boolean;
  totpMode: 'org' | 'per_device';
  immutableFiles: boolean;
  windowSteps: number;
  hasEmergencyCode: boolean;
  emergencyCodePlain?: string;
  orgTotpCode: string;
  remainingSec: number;
  otpauthUri: string;
  secretB32: string;
  syncedOnlineDevices?: number;
  updatedBy?: string;
  updatedAt?: string;
}

export interface DeviceTamperTOTP {
  deviceId: number;
  deviceName: string;
  enabled: boolean;
  totpMode: 'org' | 'per_device';
  code: string;
  remainingSec: number;
  otpauthUri: string;
}

export interface UninstallPrepareData {
  confirmToken: string;
  expiresAt: string;
  deviceId: number;
  deviceName: string;
  hostname: string;
  ip: string;
  osName: string;
  online: boolean;
}

export interface UninstallConfirmResult {
  deviceId: number;
  deviceName: string;
  accepted: boolean;
  status: string;
  purgeData: boolean;
  unregistered: boolean;
  message: string;
}

function client() {
  return createApiClient(window.location.href);
}

export function getTamperPolicy(token: string, signal?: AbortSignal) {
  return client()<TamperPolicyData>('/ops/tamper/policy', { token, signal });
}

export function saveTamperPolicy(
  token: string,
  body: {
    enabled?: boolean;
    totpMode?: 'org' | 'per_device';
    immutableFiles?: boolean;
    windowSteps?: number;
    rotateSecret?: boolean;
    generateEmergencyCode?: boolean;
  },
) {
  return client()<TamperPolicyData>('/ops/tamper/policy', {
    method: 'POST',
    token,
    body,
  });
}

export function getDeviceTamperTOTP(token: string, deviceId: number) {
  return client()<DeviceTamperTOTP>(`/ops/devices/${deviceId}/tamper/totp`, { token });
}

export function unlockDeviceTamper(token: string, deviceId: number, durationMin = 10, reason = '') {
  return client()<{ deviceId: number; deviceName: string; expiresAt: string; durationMin: number }>(
    `/ops/devices/${deviceId}/tamper/unlock`,
    {
      method: 'POST',
      token,
      body: { durationMin, reason },
    },
  );
}

export function prepareRemoteUninstall(token: string, deviceId: number) {
  return client()<UninstallPrepareData>(`/ops/devices/${deviceId}/tamper/uninstall-prepare`, {
    method: 'POST',
    token,
  });
}

export function confirmRemoteUninstall(
  token: string,
  deviceId: number,
  body: {
    confirmToken: string;
    confirmTarget: string;
    totpCode: string;
    purgeData: boolean;
    unregisterDevice: boolean;
    reason: string;
  },
) {
  return client()<UninstallConfirmResult>(`/ops/devices/${deviceId}/tamper/uninstall-confirm`, {
    method: 'POST',
    token,
    body,
  });
}
