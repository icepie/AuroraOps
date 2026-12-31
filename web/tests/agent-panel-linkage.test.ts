// @vitest-environment happy-dom
import { describe, expect, it, beforeEach } from 'vitest';
import {
  AUTO_FOLLOW_STORAGE_KEY,
  applyUIHintEvent,
  createPanelLinkageState,
  exitDesktopObserveOnly,
  formatUIHintLabel,
  getAutoFollowStatus,
  isDesktopObserveActive,
  loadAutoFollowPreference,
  pauseAutoFollow,
  resetTurnLinkage,
  resumeAutoFollow,
  saveAutoFollowPreference,
  toggleAutoFollow,
} from '../src/features/agent/rdev/panel-linkage';
import type { AgentStreamEvent } from '../src/api/agent';

describe('Agent workspace panel linkage (Auto-Follow & CUA observeOnly)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('persists Auto-Follow preference with default enabled', () => {
    expect(loadAutoFollowPreference()).toBe(true);
    saveAutoFollowPreference(false);
    expect(window.localStorage.getItem(AUTO_FOLLOW_STORAGE_KEY)).toBe('0');
    expect(loadAutoFollowPreference()).toBe(false);
    saveAutoFollowPreference(true);
    expect(loadAutoFollowPreference()).toBe(true);
  });

  it('activates desktop observeOnly on CUA approval_request and tool_start, and clears on done', () => {
    const init = createPanelLinkageState(true);
    const approvalEv: AgentStreamEvent = {
      type: 'approval_request',
      id: 'app_1',
      name: 'cua_call',
      args: '{"device_id":7,"tool":"click"}',
      uiHint: { panel: 'desktop', deviceId: 7, cuaTool: 'click', viewOnly: true },
    };
    const r1 = applyUIHintEvent(init, approvalEv, { narrow: false });
    expect(r1.applyHint).toEqual(approvalEv.uiHint);
    expect(isDesktopObserveActive(r1.next, 7)).toBe(true);
    expect(isDesktopObserveActive(r1.next, 9)).toBe(false);
    expect(r1.next.observeReason).toContain('click');

    // User manually unlocks keyboard/mouse control: subsequent CUA events stay unlocked for this turn.
    const unlocked = exitDesktopObserveOnly(r1.next);
    expect(isDesktopObserveActive(unlocked, 7)).toBe(false);
    const toolStartEv: AgentStreamEvent = {
      type: 'tool_start',
      id: 'tc_1',
      name: 'cua_call',
      args: '{"device_id":7,"tool":"type_text"}',
      uiHint: { panel: 'desktop', deviceId: 7, cuaTool: 'type_text', viewOnly: true },
    };
    const r2 = applyUIHintEvent(unlocked, toolStartEv, { narrow: false });
    expect(isDesktopObserveActive(r2.next, 7)).toBe(false);

    // Turn completion resets observe mode and override.
    const r3 = applyUIHintEvent(r2.next, { type: 'done' }, { narrow: false });
    expect(r3.next.observeDeviceId).toBeNull();
    expect(r3.next.observeOverride).toBe(false);
    expect(r3.next.observeReason).toBe('');
  });

  it('pauses follow on manual interaction without stealing focus, and resumes with latest pendingHint', () => {
    let state = createPanelLinkageState(true);
    expect(getAutoFollowStatus(state)).toBe('following');

    state = pauseAutoFollow(state);
    expect(getAutoFollowStatus(state)).toBe('paused');

    const ev: AgentStreamEvent = {
      type: 'tool_start',
      id: 'tc_2',
      name: 'device_telemetry',
      args: '{"device_id":3}',
      uiHint: { panel: 'telemetry', deviceId: 3 },
    };
    const r1 = applyUIHintEvent(state, ev, { narrow: false });
    expect(r1.applyHint).toBeNull();
    expect(r1.next.pendingHint).toEqual(ev.uiHint);

    const resumed = resumeAutoFollow(r1.next);
    expect(getAutoFollowStatus(resumed.next)).toBe('following');
    expect(resumed.applyHint).toEqual(ev.uiHint);
    expect(resumed.next.pendingHint).toBeNull();
  });

  it('does not auto-expand panel on narrow viewports, queueing pendingHint instead', () => {
    const state = createPanelLinkageState(true);
    const ev: AgentStreamEvent = {
      type: 'tool_start',
      id: 'tc_3',
      name: 'cua_call',
      args: '{"device_id":5,"tool":"get_desktop_state"}',
      uiHint: { panel: 'desktop', deviceId: 5, cuaTool: 'get_desktop_state', viewOnly: true },
    };
    const r = applyUIHintEvent(state, ev, { narrow: true });
    expect(r.applyHint).toBeNull();
    expect(r.next.pendingHint).toEqual(ev.uiHint);
    expect(isDesktopObserveActive(r.next, 5)).toBe(true);
  });

  it('always invalidates file preview cache on write_file/edit_file tool_end even when follow is paused', () => {
    const paused = pauseAutoFollow(createPanelLinkageState(true));
    const ev: AgentStreamEvent = {
      type: 'tool_end',
      id: 'tc_4',
      name: 'edit_file',
      result: 'ok',
      uiHint: { panel: 'file', deviceId: 7, path: '/etc/hosts', refresh: true },
    };
    const r = applyUIHintEvent(paused, ev, { narrow: false });
    expect(r.applyHint).toBeNull();
    expect(r.invalidateFile).toEqual({ deviceId: 7, path: '/etc/hosts' });
  });

  it('toggles Auto-Follow and resets per-turn linkage cleanly', () => {
    const s0 = createPanelLinkageState(true);
    const off = toggleAutoFollow(s0);
    expect(getAutoFollowStatus(off.next)).toBe('disabled');
    const on = toggleAutoFollow(off.next);
    expect(getAutoFollowStatus(on.next)).toBe('following');

    const dirty = resetTurnLinkage({
      ...pauseAutoFollow(on.next),
      pendingHint: { panel: 'files', deviceId: 2 },
      observeDeviceId: 2,
      observeReason: 'x',
      observeOverride: true,
    });
    expect(dirty.followEnabled).toBe(true);
    expect(dirty.followPaused).toBe(false);
    expect(dirty.pendingHint).toBeNull();
    expect(dirty.observeDeviceId).toBeNull();
    expect(dirty.observeOverride).toBe(false);
  });

  it('formats human-readable labels for linkage banner', () => {
    expect(formatUIHintLabel({ panel: 'desktop', deviceId: 7, viewOnly: true }, '银河麒麟-md-pc')).toBe(
      '银河麒麟-md-pc · 桌面（只读观察）',
    );
    expect(formatUIHintLabel({ panel: 'file', deviceId: 7, path: '/etc/nginx/nginx.conf' }, '节点A')).toBe(
      '节点A · nginx.conf',
    );
    expect(formatUIHintLabel({ panel: 'telemetry', deviceId: 7 })).toBe('设备 #7 · 实时监控');
  });
});
