// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ComposerFrame,
  DayDivider,
  DropZoneOverlay,
} from '../src/components/patterns/conversation';
import { DeviceIdentityHeader } from '../src/components/patterns/workspace';
import { formatBytes, formatDayLabel, formatPercent, formatRate, formatUptime } from '../src/lib/format';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const SRC_ROOT = path.resolve(__dirname, '../src');

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function listImportSpecifiers(filePath: string): string[] {
  const src = fs.readFileSync(filePath, 'utf8');
  const specs: string[] = [];
  const rx = /(?:from|import\()\s*['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(src)) !== null) {
    specs.push(m[1]);
  }
  return specs;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('UI component architecture boundaries', () => {
  it('keeps features/chat decoupled from features/agent and features/admin', () => {
    const chatFiles = walkFiles(path.join(SRC_ROOT, 'features/chat'));
    const violations: string[] = [];
    for (const file of chatFiles) {
      for (const spec of listImportSpecifiers(file)) {
        if (spec.includes('/agent') || spec.includes('/admin/')) {
          violations.push(`${path.relative(SRC_ROOT, file)} -> ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('prevents cross-feature imports of features/admin/AdminDialog', () => {
    const featureFiles = walkFiles(path.join(SRC_ROOT, 'features'));
    const violations: string[] = [];
    for (const file of featureFiles) {
      const rel = path.relative(path.join(SRC_ROOT, 'features'), file);
      if (rel.startsWith('admin' + path.sep)) continue;
      for (const spec of listImportSpecifiers(file)) {
        if (spec.includes('admin/AdminDialog')) {
          violations.push(`${rel} -> ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('keeps components/rich and shared patterns free of features/* imports', () => {
    const dirs = [
      path.join(SRC_ROOT, 'components/rich'),
      path.join(SRC_ROOT, 'components/patterns/conversation'),
      path.join(SRC_ROOT, 'components/patterns/device-rail'),
      path.join(SRC_ROOT, 'components/patterns/delivery'),
      path.join(SRC_ROOT, 'components/patterns/hardware'),
      path.join(SRC_ROOT, 'state'),
      path.join(SRC_ROOT, 'lib'),
      path.join(SRC_ROOT, 'api'),
    ];
    const violations: string[] = [];
    for (const dir of dirs) {
      for (const file of walkFiles(dir)) {
        for (const spec of listImportSpecifiers(file)) {
          if (spec.includes('/features/')) {
            violations.push(`${path.relative(SRC_ROOT, file)} -> ${spec}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('prevents cross-feature coupling for decoupled modules (chat, agent, assets, software, enrollment, monitor, serverfiles)', () => {
    const decoupled = ['chat', 'agent', 'assets', 'software', 'enrollment', 'monitor', 'serverfiles'];
    const featuresRoot = path.join(SRC_ROOT, 'features');
    const violations: string[] = [];
    for (const feat of decoupled) {
      for (const file of walkFiles(path.join(featuresRoot, feat))) {
        for (const spec of listImportSpecifiers(file)) {
          if (!spec.startsWith('.')) continue;
          const resolved = path.normalize(path.join(path.dirname(file), spec));
          if (!resolved.startsWith(featuresRoot + path.sep)) continue;
          const targetFeat = path.relative(featuresRoot, resolved).split(path.sep)[0];
          if (targetFeat !== feat) {
            violations.push(`${path.relative(featuresRoot, file)} -> ${targetFeat}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('keeps assets <-> inventory cycle broken', () => {
    const invFiles = walkFiles(path.join(SRC_ROOT, 'features/inventory'));
    const violations: string[] = [];
    for (const file of invFiles) {
      for (const spec of listImportSpecifiers(file)) {
        if (spec.includes('../assets')) {
          violations.push(`${path.relative(SRC_ROOT, file)} -> ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});

describe('Shared formatting and conversation/workspace primitives', () => {
  it('formats bytes, rates, percentages, uptime, and day labels consistently', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(null)).toBe('—');
    expect(formatRate(2048)).toBe('2.0 KB/s');
    expect(formatPercent(42.34)).toBe('42.3%');
    expect(formatUptime(90061)).toBe('1d 1h');
    expect(formatDayLabel(new Date().toISOString())).toBe('今天');
  });

  it('renders ComposerFrame, DayDivider, DropZoneOverlay, and DeviceIdentityHeader', async () => {
    const onSubmit = vi.fn();
    const onChange = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <div className="relative">
          <DeviceIdentityHeader
            name="Kylin-pc"
            osName="Kylin V10 SP1"
            online
            subtitle="192.168.200.197"
          />
          <DayDivider label="今天" />
          <DropZoneOverlay visible label="松开上传" />
          <ComposerFrame
            value="hello"
            onChange={onChange}
            onSubmit={onSubmit}
            placeholder="输入内容"
            rightControls={<button type="button">发送</button>}
          />
        </div>,
      );
    });

    expect(host.textContent).toContain('Kylin-pc');
    expect(host.textContent).toContain('192.168.200.197');
    expect(host.textContent).toContain('今天');
    expect(host.textContent).toContain('松开上传');

    const textarea = host.querySelector('textarea')!;
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
  });
});
