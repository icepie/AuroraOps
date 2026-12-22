// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ICON_CATALOG,
  ICON_CATEGORIES,
  LEGACY_ICON_ALIASES,
  defaultDeptIcon,
  defaultLocationIcon,
  isKnownCatalogIcon,
  resolveCatalogIcon,
} from '../src/components/icon-library';
import { IconPicker } from '../src/components/patterns/IconPicker';
import { menuDraft, menuIcons, menuPayload } from '../src/features/admin/menu-model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
});

describe('built-in icon library', () => {
  it('exposes at least 80 unique categorized icons with valid glyphs', () => {
    expect(ICON_CATALOG.length).toBeGreaterThanOrEqual(80);
    const seen = new Set<string>();
    const validCategories = new Set(ICON_CATEGORIES.map((c) => c.id));
    for (const item of ICON_CATALOG) {
      expect(seen.has(item.key)).toBe(false);
      seen.add(item.key);
      expect(item.key).toMatch(/^[a-z0-9][a-z0-9_-]{0,63}$/);
      expect(item.label.length).toBeGreaterThan(0);
      expect(validCategories.has(item.category)).toBe(true);
      expect(item.svg).toBeTruthy();
    }
  });

  it('resolves all legacy menu icon aliases and default location/department icons', () => {
    for (const key of Object.keys(menuIcons)) {
      expect(LEGACY_ICON_ALIASES[key]).toBeTruthy();
      expect(resolveCatalogIcon(key)).toBeDefined();
      expect(isKnownCatalogIcon(key)).toBe(true);
    }
    for (const type of ['campus', 'building', 'floor', 'room', 'rack', 'area', '']) {
      expect(resolveCatalogIcon(defaultLocationIcon(type))).toBeDefined();
    }
    for (const level of [1, 2, 3, 4]) {
      expect(resolveCatalogIcon(defaultDeptIcon(level))).toBeDefined();
    }
  });

  it('validates both new catalog keys and legacy keys in menuPayload', () => {
    const base = {
      ...menuDraft(null),
      title: '测试入口',
      name: 'testEntry',
      path: 'test-entry',
      type: 2,
      frameSrc: 'https://example.com',
    };
    const okNew = menuPayload(null, { ...base, icon: 'server' });
    expect(okNew.error).toBe('');
    expect(okNew.value?.icon).toBe('server');

    const okLegacy = menuPayload(null, { ...base, icon: 'DesktopOutlined' });
    expect(okLegacy.error).toBe('');
    expect(okLegacy.value?.icon).toBe('DesktopOutlined');

    const bad = menuPayload(null, { ...base, icon: 'non-existent-icon-xyz' });
    expect(bad.value).toBeNull();
    expect(bad.error).toContain('图标无效');
  });

  it('supports expanding, searching, selecting, and clearing in IconPicker', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const onChange = vi.fn();
    act(() => {
      root!.render(
        <IconPicker
          title="位置图标"
          defaultCategory="place"
          collapsible
          value=""
          fallbackIcon="building"
          onChange={onChange}
        />,
      );
    });

    // Initially collapsed; expand button displays catalog count
    const expandBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('选择图标'),
    );
    expect(expandBtn).toBeTruthy();
    act(() => {
      expandBtn!.click();
    });

    // Search for "机柜"
    const searchInput = container.querySelector('input[type="search"]') as HTMLInputElement | null;
    expect(searchInput).toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(searchInput, '机柜');
      searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const rackBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.getAttribute('title')?.includes('(server)'),
    );
    expect(rackBtn).toBeTruthy();
    act(() => {
      rackBtn!.click();
    });
    expect(onChange).toHaveBeenCalledWith('server');

    // Re-render with selected value and verify clear button resets to ""
    act(() => {
      root!.render(
        <IconPicker
          title="位置图标"
          defaultCategory="place"
          collapsible
          value="server"
          fallbackIcon="building"
          onChange={onChange}
        />,
      );
    });
    const clearBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('恢复默认'),
    );
    expect(clearBtn).toBeTruthy();
    act(() => {
      clearBtn!.click();
    });
    expect(onChange).toHaveBeenCalledWith('');
  });
});
