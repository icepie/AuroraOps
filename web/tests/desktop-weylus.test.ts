import { describe, expect, it } from 'vitest';
import {
  clipboardFingerprint,
  desktopEncoderAcceleration,
  formatWeylusEncoderStatus,
  gpuDesktopMaxVideoSize,
  gpuKeyMessage,
  gpuPointerMessage,
  gpuPointerTypes,
  gpuVideoContentRect,
  gpuWheelEventMessage,
  gpuWheelMessage,
  normalizeClipboardItems,
} from '../src/features/devices/desktop-weylus';

describe('Weylus GPU desktop protocol helpers', () => {
  it('maps letterboxed video content rect and normalized pointer coordinates accurately', () => {
    const container = { left: 0, top: 0, width: 1000, height: 1000 };
    const painted = gpuVideoContentRect({
      rect: container,
      videoWidth: 1920,
      videoHeight: 1080,
      fit: 'fit',
    });
    expect(Math.round(painted.width)).toBe(1000);
    expect(Math.round(painted.height)).toBe(563);
    expect(Math.round(painted.top)).toBe(219);

    // Stretch fills entire container without letterboxing
    const stretched = gpuVideoContentRect({
      rect: container,
      videoWidth: 1920,
      videoHeight: 1080,
      fit: 'fit',
      stretch: true,
    });
    expect(stretched).toEqual(container);

    const msg = gpuPointerMessage(
      {
        clientX: 500,
        clientY: 500,
        pointerId: 1,
        timeStamp: 12.5,
        isPrimary: true,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        movementX: 4,
        movementY: -2,
      },
      {
        rect: painted,
        previous: { x: 496, y: 502 },
        eventType: 'pointerdown',
        minPressure: 0.75,
      },
    );
    expect(msg.PointerEvent.event_type).toBe('pointerdown');
    expect(msg.PointerEvent.button).toBe(1);
    expect(msg.PointerEvent.x).toBeCloseTo(0.5, 2);
    expect(msg.PointerEvent.y).toBeCloseTo(0.5, 2);
    expect(msg.PointerEvent.pressure).toBe(0.75);

    // Locked virtual point overrides frozen clientX/clientY
    const lockedMsg = gpuPointerMessage(
      {
        clientX: 0,
        clientY: 0,
        pointerId: 1,
        timeStamp: 20,
        isPrimary: true,
        pointerType: 'mouse',
        button: -1,
        buttons: 0,
        movementX: 10,
        movementY: 5,
      },
      {
        rect: painted,
        previous: { x: 0, y: 0 },
        eventType: 'pointermove',
        point: { x: 0.25, y: 0.75 },
      },
    );
    expect(lockedMsg.PointerEvent.x).toBe(0.25);
    expect(lockedMsg.PointerEvent.y).toBe(0.75);
  });

  it('computes GPU max video size, pointer types, wheel deltaMode scaling, and clipboard fingerprints', () => {
    expect(
      gpuDesktopMaxVideoSize({ scale: 0, ratio: 2, viewportWidth: 1280, viewportHeight: 720 }),
    ).toEqual({ width: 0, height: 0 });
    expect(
      gpuDesktopMaxVideoSize({ scale: 1.5, ratio: 1, viewportWidth: 1000, viewportHeight: 500 }),
    ).toEqual({ width: 1500, height: 750 });

    expect(gpuPointerTypes({ enableMouse: true, enablePen: false, enableTouch: true })).toEqual([
      'mouse',
      'touch',
    ]);

    expect(
      gpuWheelEventMessage({ deltaX: 2, deltaY: 3, deltaMode: 1, timeStamp: 10 }),
    ).toEqual({
      WheelEvent: { dx: 20, dy: -30, timestamp: 10000 },
    });

    const items = normalizeClipboardItems({ text: 'hello' });
    expect(items).toHaveLength(1);
    expect(items[0].mime).toBe('text/plain');
    expect(clipboardFingerprint(items)).toContain('text/plain:');
  });

  it('formats Weylus keyboard, wheel, and hardware/software encoder labels', () => {
    const key = gpuKeyMessage(
      {
        code: 'KeyA',
        key: 'a',
        location: 0,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      },
      'down',
    );
    expect(key.KeyboardEvent).toMatchObject({
      event_type: 'down',
      code: 'KeyA',
      key: 'a',
      ctrl: true,
      shift: false,
    });
    expect(gpuWheelMessage(0, -120)).toEqual({ WheelEvent: { dx: 0, dy: -120 } });

    expect(desktopEncoderAcceleration('h264_vaapi')).toBe('hardware');
    expect(desktopEncoderAcceleration('h264_nvenc')).toBe('hardware');
    expect(desktopEncoderAcceleration('mediafoundation')).toBe('hardware');
    expect(desktopEncoderAcceleration('libx264')).toBe('software');
    expect(formatWeylusEncoderStatus({ encoderBackend: 'h264_vaapi' })).toBe(
      '硬件编码: h264_vaapi',
    );
    expect(formatWeylusEncoderStatus({ encoderBackend: 'libx264' })).toBe('软件编码: libx264');
    expect(formatWeylusEncoderStatus({ encoderBackend: '等待视频流' })).toBe('');
  });
});
