import { describe, expect, it } from 'vitest';
import {
  computeCursorPixelsPerLogicalUnit,
  DesktopCursorPresenter,
} from '../src/features/devices/desktop-cursor';

describe('desktop-cursor', () => {
  it('hides local cursor when host embeds cursor, and falls back to default after timeout', () => {
    const presenter = new DesktopCursorPresenter();
    presenter.observe({ renderMode: 'embedded', shape: 'default', visible: true }, 1000);
    expect(presenter.resolveCssCursor(1200)).toBe('none');
    expect(presenter.shouldHideLocalCursor(1200)).toBe(true);

    // After 1500ms heartbeat timeout, recover to default arrow so user is never blind.
    expect(presenter.resolveCssCursor(2600)).toBe('default');
    expect(presenter.shouldHideLocalCursor(2600)).toBe(false);
  });

  it('tracks separate shapes and preserves macOS locator on system_hidden', () => {
    const presenter = new DesktopCursorPresenter();
    presenter.observe({ renderMode: 'separate', shape: 'pointer', visible: true }, 1000);
    expect(presenter.resolveCssCursor(1100, 'macos')).toBe('pointer');

    presenter.observe(
      { renderMode: 'hidden', shape: 'none', visible: false, hiddenReason: 'system_hidden' },
      1200,
    );
    expect(presenter.resolveCssCursor(1300, 'macos')).toBe('pointer');
    expect(presenter.resolveCssCursor(1300, 'linux')).toBe('none');
  });

  it('computes tight non-transparent bounding box scaling for RGBA cursor bitmaps', () => {
    // 64x64 canvas with a 24x24 opaque cursor painted at [0..24, 0..24]
    const rgba = new Uint8Array(64 * 64 * 4);
    for (let y = 0; y < 24; y++) {
      for (let x = 0; x < 24; x++) {
        rgba[(y * 64 + x) * 4 + 3] = 255;
      }
    }
    expect(computeCursorPixelsPerLogicalUnit(rgba, 64, 64, 24)).toBeCloseTo(1, 4);
  });
});
