/* Pure state & decision helpers for Agent workspace panel linkage (Auto-Follow
 * + CUA read-only observe mode + file cache invalidation). */
import type { AgentStreamEvent, AgentToolUIHint } from '../../../api/agent';

export const AUTO_FOLLOW_STORAGE_KEY = 'auroraops.agent.autoFollow.v1';

export type AutoFollowStatus = 'following' | 'paused' | 'disabled';

export interface PanelLinkageState {
  followEnabled: boolean;
  followPaused: boolean;
  pendingHint: AgentToolUIHint | null;
  /** Active CUA observe-only session bound to a device during the current turn. */
  observeDeviceId: number | null;
  observeReason: string;
  /** User explicitly unlocked desktop input during the current turn. */
  observeOverride: boolean;
}

export interface LinkageDecision {
  next: PanelLinkageState;
  /** Non-null when the workspace should immediately switch device / panel / file tab. */
  applyHint: AgentToolUIHint | null;
  /** Non-null when an open file preview cache entry should be invalidated & reloaded. */
  invalidateFile: { deviceId: number; path: string } | null;
}

export function loadAutoFollowPreference(): boolean {
  try {
    const raw = window.localStorage.getItem(AUTO_FOLLOW_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveAutoFollowPreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_FOLLOW_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    /* ignore storage errors */
  }
}

export function createPanelLinkageState(followEnabled = true): PanelLinkageState {
  return {
    followEnabled,
    followPaused: false,
    pendingHint: null,
    observeDeviceId: null,
    observeReason: '',
    observeOverride: false,
  };
}

export function getAutoFollowStatus(state: PanelLinkageState): AutoFollowStatus {
  if (!state.followEnabled) return 'disabled';
  return state.followPaused ? 'paused' : 'following';
}

export function extractUIHint(ev: AgentStreamEvent): {
  hint: AgentToolUIHint | null;
  phase: 'approval' | 'tool_start' | 'tool_end' | null;
} {
  if (ev.type === 'approval_request') {
    return { hint: ev.uiHint ?? null, phase: 'approval' };
  }
  if (ev.type === 'tool_start') {
    return { hint: ev.uiHint ?? null, phase: 'tool_start' };
  }
  if (ev.type === 'tool_end') {
    return { hint: ev.uiHint ?? null, phase: 'tool_end' };
  }
  return { hint: null, phase: null };
}

export function formatCuaObserveReason(cuaTool?: string, isApproval = false): string {
  const tool = (cuaTool || '').trim();
  if (isApproval) {
    return tool ? `等待审批 CUA 操作（${tool}）` : '等待审批 CUA 桌面操作';
  }
  return tool ? `智能体正在执行 CUA 操作（${tool}）` : '智能体正在执行 CUA 桌面操作';
}

export function formatUIHintLabel(hint: AgentToolUIHint, deviceName?: string): string {
  const target = deviceName || (hint.deviceId ? `设备 #${hint.deviceId}` : '目标设备');
  switch (hint.panel) {
    case 'desktop':
      return `${target} · 桌面${hint.viewOnly ? '（只读观察）' : ''}`;
    case 'file': {
      const base = (hint.path || '').split(/[\\/]/).filter(Boolean).pop() || hint.path || '文件';
      return `${target} · ${base}`;
    }
    case 'files':
      return `${target} · 文件浏览`;
    case 'telemetry':
      return `${target} · 实时监控`;
    case 'terminal':
      return `${target} · 远程终端`;
    default:
      return target;
  }
}

export function applyUIHintEvent(
  state: PanelLinkageState,
  ev: AgentStreamEvent,
  opts: { narrow: boolean },
): LinkageDecision {
  if (ev.type === 'done' || ev.type === 'error') {
    return {
      next: {
        ...state,
        observeDeviceId: null,
        observeReason: '',
        observeOverride: false,
      },
      applyHint: null,
      invalidateFile: null,
    };
  }

  const { hint, phase } = extractUIHint(ev);
  if (!hint) {
    return { next: state, applyHint: null, invalidateFile: null };
  }

  // File write/edit completion always invalidates cache even when Auto-Follow is paused.
  if (phase === 'tool_end' && hint.refresh && hint.panel === 'file' && hint.deviceId && hint.path) {
    return {
      next: state,
      applyHint: null,
      invalidateFile: { deviceId: hint.deviceId, path: hint.path },
    };
  }

  if (phase === 'tool_end') {
    return { next: state, applyHint: null, invalidateFile: null };
  }

  let nextObserveDeviceId = state.observeDeviceId;
  let nextObserveReason = state.observeReason;
  if (hint.panel === 'desktop' && hint.viewOnly && hint.deviceId) {
    nextObserveDeviceId = hint.deviceId;
    nextObserveReason = formatCuaObserveReason(hint.cuaTool, phase === 'approval');
  }

  const canAutoApply = state.followEnabled && !state.followPaused && !opts.narrow;
  if (!canAutoApply) {
    return {
      next: {
        ...state,
        pendingHint: hint,
        observeDeviceId: nextObserveDeviceId,
        observeReason: nextObserveReason,
      },
      applyHint: null,
      invalidateFile: null,
    };
  }

  return {
    next: {
      ...state,
      pendingHint: null,
      observeDeviceId: nextObserveDeviceId,
      observeReason: nextObserveReason,
    },
    applyHint: hint,
    invalidateFile: null,
  };
}

export function pauseAutoFollow(state: PanelLinkageState): PanelLinkageState {
  if (!state.followEnabled || state.followPaused) return state;
  return { ...state, followPaused: true };
}

export function resumeAutoFollow(state: PanelLinkageState): {
  next: PanelLinkageState;
  applyHint: AgentToolUIHint | null;
} {
  const hint = state.pendingHint;
  return {
    next: {
      ...state,
      followEnabled: true,
      followPaused: false,
      pendingHint: null,
    },
    applyHint: hint,
  };
}

export function toggleAutoFollow(state: PanelLinkageState): {
  next: PanelLinkageState;
  applyHint: AgentToolUIHint | null;
} {
  if (!state.followEnabled) {
    return resumeAutoFollow(state);
  }
  if (state.followPaused) {
    return resumeAutoFollow(state);
  }
  return {
    next: {
      ...state,
      followEnabled: false,
      followPaused: false,
    },
    applyHint: null,
  };
}

export function exitDesktopObserveOnly(state: PanelLinkageState): PanelLinkageState {
  if (state.observeOverride) return state;
  return { ...state, observeOverride: true };
}

export function resetTurnLinkage(state: PanelLinkageState): PanelLinkageState {
  return {
    ...state,
    followPaused: false,
    pendingHint: null,
    observeDeviceId: null,
    observeReason: '',
    observeOverride: false,
  };
}

export function isDesktopObserveActive(state: PanelLinkageState, panelDeviceId: number | null): boolean {
  return Boolean(
    !state.observeOverride &&
      state.observeDeviceId &&
      panelDeviceId &&
      state.observeDeviceId === panelDeviceId,
  );
}
