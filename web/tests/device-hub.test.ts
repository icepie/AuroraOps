import { describe, expect, it } from 'vitest';
import {
  detectOsFamily,
  isValidDeviceModuleId,
  osFamilyLabel,
  resolveDeviceModules,
} from '../src/features/devices/hub/registry';
import { validateNetworkForm } from '../src/features/devices/hub/DeviceNetworkPanel';

describe('Device Hub capability registry', () => {
  it('classifies OS families accurately including Kylin and UOS', () => {
    expect(detectOsFamily('Kylin Linux Desktop V10 (SP1)')).toBe('kylin');
    expect(detectOsFamily('银河麒麟桌面操作系统 V10')).toBe('kylin');
    expect(detectOsFamily('UnionTech OS Desktop 20')).toBe('uos');
    expect(detectOsFamily('统信 UOS 专业版')).toBe('uos');
    expect(detectOsFamily('Windows 11 Pro')).toBe('windows');
    expect(detectOsFamily('macOS 15.3')).toBe('macos');
    expect(detectOsFamily('Ubuntu 24.04 LTS')).toBe('linux');
    expect(detectOsFamily('')).toBe('unknown');

    expect(osFamilyLabel('kylin')).toBe('银河麒麟');
    expect(osFamilyLabel('uos')).toBe('统信 UOS');
  });

  it('resolves core device hub modules and validates module IDs', () => {
    const mods = resolveDeviceModules({ osName: 'Kylin V10' });
    const ids = mods.map((m) => m.id);
    expect(ids).toContain('overview');
    expect(ids).toContain('desktop');
    expect(ids).toContain('terminal');
    expect(ids).toContain('files');
    expect(ids).toContain('telemetry');
    expect(ids).toContain('network');
    expect(ids).toContain('kylin');
    expect(ids).not.toContain('uos');
    expect(ids).toContain('inventory');
    expect(ids).toContain('tamper');

    const winIds = resolveDeviceModules({ osName: 'Windows 11 Pro' }).map((m) => m.id);
    expect(winIds).not.toContain('kylin');
    expect(winIds).not.toContain('uos');

    const uosIds = resolveDeviceModules({ osName: 'UnionTech OS Desktop 20' }).map((m) => m.id);
    expect(uosIds).toContain('uos');
    expect(uosIds).not.toContain('kylin');

    expect(isValidDeviceModuleId('network')).toBe(true);
    expect(isValidDeviceModuleId('kylin')).toBe(true);
    expect(isValidDeviceModuleId('uos')).toBe(true);
    expect(isValidDeviceModuleId('files')).toBe(true);
    expect(isValidDeviceModuleId('unknown-mod')).toBe(false);
  });

  it('validates network configuration inputs for DHCP and static IPv4', () => {
    expect(
      validateNetworkForm({
        iface: 'eth0',
        mode: 'dhcp',
        ip: '',
        prefix: '24',
        gateway: '',
        dnsText: '223.5.5.5, 114.114.114.114',
      }),
    ).toBeNull();

    expect(
      validateNetworkForm({
        iface: 'eth0',
        mode: 'static',
        ip: '192.168.10.50',
        prefix: '24',
        gateway: '192.168.10.1',
        dnsText: '223.5.5.5',
      }),
    ).toBeNull();

    expect(
      validateNetworkForm({
        iface: '',
        mode: 'dhcp',
        ip: '',
        prefix: '24',
        gateway: '',
        dnsText: '',
      }),
    ).toContain('网卡名称');

    expect(
      validateNetworkForm({
        iface: 'eth0',
        mode: 'static',
        ip: '999.1.1.1',
        prefix: '24',
        gateway: '',
        dnsText: '',
      }),
    ).toContain('IPv4');
  });
});
