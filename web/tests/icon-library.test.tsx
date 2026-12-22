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
import { AdminDialog } from '../src/features/admin/AdminDialog';
import { menuDraft, menuIcons, menuPayload } from '../src/features/admin/menu-model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function openRadixTrigger(el: HTMLElement) {
  el.dispatchEvent(new PointerEvent('pointerdown', { button: 0, ctrlKey: false, bubbles: true }));
  el.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
  el.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true }));
}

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

  it('opens a floating popover, searches icons, selects and auto-closes, and resets to default', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const onChange = vi.fn();
    act(() => {
      root!.render(
        <IconPicker
          variant="tile"
          ariaLabel="选择位置图标"
          defaultCategory="place"
          value=""
          fallbackIcon="building"
          onChange={onChange}
        />,
      );
    });

    expect(document.querySelector('[data-icon-picker-popover]')).toBeNull();

    const trigger = container.querySelector<HTMLButtonElement>('[data-icon-picker]');
    expect(trigger).toBeTruthy();
    act(() => {
      openRadixTrigger(trigger!);
    });

    const popover = document.querySelector('[data-icon-picker-popover]');
    expect(popover).toBeTruthy();

    const searchInput = popover!.querySelector<HTMLInputElement>('input[aria-label="搜索内置图标"]');
    expect(searchInput).toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(searchInput, '机柜');
      searchInput!.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const rackBtn = popover!.querySelector<HTMLButtonElement>('button[aria-label="机柜"]');
    expect(rackBtn).toBeTruthy();
    act(() => {
      rackBtn!.click();
    });
    expect(onChange).toHaveBeenCalledWith('server');
    expect(document.querySelector('[data-icon-picker-popover]')).toBeNull();

    act(() => {
      root!.render(
        <IconPicker
          variant="tile"
          ariaLabel="选择位置图标"
          defaultCategory="place"
          value="server"
          fallbackIcon="building"
          onChange={onChange}
        />,
      );
    });
    act(() => {
      openRadixTrigger(container!.querySelector<HTMLButtonElement>('[data-icon-picker]')!);
    });
    const reopenPopover = document.querySelector('[data-icon-picker-popover]');
    expect(reopenPopover).toBeTruthy();
    const clearBtn = Array.from(reopenPopover!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('恢复默认'),
    );
    expect(clearBtn).toBeTruthy();
    act(() => {
      clearBtn!.click();
    });
    expect(onChange).toHaveBeenCalledWith('');
    expect(document.querySelector('[data-icon-picker-popover]')).toBeNull();
  });

  it('portals outside AdminDialog so the dialog overflow-hidden never clips the icon popover', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const onChange = vi.fn();
    const onClose = vi.fn();
    act(() => {
      root!.render(
        <AdminDialog title="新建位置" onClose={onClose}>
          <IconPicker
            variant="tile"
            ariaLabel="选择位置图标"
            defaultCategory="place"
            value=""
            fallbackIcon="building"
            onChange={onChange}
          />
        </AdminDialog>,
      );
    });

    const dialogEl = document.querySelector('.ao-bb-dialog-content');
    expect(dialogEl).toBeTruthy();
    const trigger = dialogEl!.querySelector<HTMLButtonElement>('[data-icon-picker]');
    expect(trigger).toBeTruthy();

    act(() => {
      openRadixTrigger(trigger!);
    });

    const popover = document.querySelector('[data-icon-picker-popover]');
    expect(popover).toBeTruthy();
    // Crucial regression guard: popover MUST live outside .ao-bb-dialog-content (portaled to body)
    expect(dialogEl!.contains(popover)).toBe(false);

    const buildingBtn = popover!.querySelector<HTMLButtonElement>('button[aria-label="大楼"]');
    expect(buildingBtn).toBeTruthy();
    act(() => {
      buildingBtn!.click();
    });
    expect(onChange).toHaveBeenCalledWith('building');
    // Popover closed while AdminDialog stays open
    expect(document.querySelector('[data-icon-picker-popover]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});
