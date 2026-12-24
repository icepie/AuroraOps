import { describe, expect, it } from 'vitest';
import {
  detectOsFamily,
  isValidDeviceModuleId,
  osFamilyLabel,
  resolveDeviceModules,
} from '../src/features/devices/hub/registry';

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
    expect(ids).toContain('inventory');
    expect(ids).toContain('tamper');

    expect(isValidDeviceModuleId('files')).toBe(true);
    expect(isValidDeviceModuleId('unknown-mod')).toBe(false);
  });
});
