import { describe, expect, it } from 'vitest';
import {
  desktopEncoderAcceleration,
  formatWeylusEncoderStatus,
  gpuKeyMessage,
  gpuPointerMessage,
  gpuVideoContentRect,
  gpuWheelMessage,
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
      { rect: painted, previous: { x: 496, y: 502 }, eventType: 'pointerdown' },
    );
    expect(msg.PointerEvent.event_type).toBe('pointerdown');
    expect(msg.PointerEvent.button).toBe(1);
    expect(msg.PointerEvent.x).toBeCloseTo(0.5, 2);
    expect(msg.PointerEvent.y).toBeCloseTo(0.5, 2);
  });

  it('formats Weylus keyboard, wheel, and hardware/software encoder labels', () => {
    const key = gpuKeyMessage(
      { code: 'KeyA', key: 'a', location: 0, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false },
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
    expect(formatWeylusEncoderStatus({ encoderBackend: 'h264_vaapi' })).toBe('硬件编码: h264_vaapi');
    expect(formatWeylusEncoderStatus({ encoderBackend: 'libx264' })).toBe('软件编码: libx264');
    expect(formatWeylusEncoderStatus({ encoderBackend: '等待视频流' })).toBe('');
  });
});
