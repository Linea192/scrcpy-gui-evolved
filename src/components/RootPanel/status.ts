/**
 * Pure derivation helpers for the Root tab: turn the backend's
 * `get_root_status` JSON into the UI's status model. Kept free of React so
 * the status logic (and its precedence rules) can be unit-tested directly —
 * the spec is strict that these statuses mean exactly what they claim, so
 * the mapping deserves tests, not vibes.
 */

export type RootStatusKind =
  | 'rooted'
  | 'not_rooted'
  | 'available_not_authorized'
  | 'manager_detected'
  | 'bootloader_locked'
  | 'unknown';

/** Visual tone for the status badge, matching the existing status styling. */
export type StatusTone = 'success' | 'warning' | 'danger' | 'info';

export interface RootManagerInfo {
  name: string;
  package: string;
  version: string;
}

export interface RootStatusResponse {
  error?: boolean;
  message?: string;
  status?: RootStatusKind;
  su_present?: boolean;
  su_grant?: string;
  uid0?: boolean;
  managers?: RootManagerInfo[];
  bootloader?: {
    locked?: boolean | null;
    vbmeta_device_state?: string | null;
    verified_boot_state?: string | null;
    oem_unlock_allowed?: boolean | null;
  };
  build_type?: string;
  adb_root_capable?: boolean;
  emulator?: {
    is_emulator: boolean;
    kind: string;
    name: string;
    evidence: string[];
  };
  device?: {
    manufacturer: string;
    model: string;
    codename: string;
    android_version: string;
    sdk_version: string;
  };
}

export interface DerivedRootStatus {
  kind: RootStatusKind | 'no_device' | 'error';
  /** i18n key under root.status.* */
  labelKey: string;
  tone: StatusTone;
}

const STATUS_TONES: Record<RootStatusKind, StatusTone> = {
  rooted: 'success',
  available_not_authorized: 'warning',
  manager_detected: 'info',
  bootloader_locked: 'danger',
  not_rooted: 'danger',
  unknown: 'info',
};

export function deriveRootStatus(response: RootStatusResponse | null): DerivedRootStatus {
  if (!response) {
    return { kind: 'no_device', labelKey: 'root.status.noDevice', tone: 'info' };
  }
  if (response.error) {
    return { kind: 'error', labelKey: 'root.status.error', tone: 'danger' };
  }
  const kind = response.status ?? 'unknown';
  return {
    kind,
    labelKey: `root.status.${kind}`,
    tone: STATUS_TONES[kind] ?? 'info',
  };
}

/** Badge classes per tone, in the app's existing badge style. */
export const TONE_CLASSES: Record<StatusTone, string> = {
  success: 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400',
  warning: 'bg-amber-500/10 border-amber-500/40 text-amber-400',
  danger: 'bg-red-500/10 border-red-500/40 text-red-400',
  info: 'bg-primary/10 border-primary/40 text-primary',
};

/**
 * Feasibility classification from the backend (spec §5B):
 * 0 = emulator (handled by the emulator card, not this classification)
 * 1 = documented method, 2 = possible with requirements,
 * 3 = no reliable method, 4 = insufficient information.
 */
export type FeasibilityClassification = 0 | 1 | 2 | 3 | 4;

export interface FeasibilityResponse {
  error?: boolean;
  message?: string;
  classification?: FeasibilityClassification;
  method?: {
    name: string;
    summary: string;
    requirements: string[];
    tools: string[];
    files: string[];
    factory_reset_required: boolean;
    docs: string[];
  } | null;
  warnings?: string[];
}

export function feasibilityLabelKey(c: FeasibilityClassification): string {
  return `root.feasibility.class${c}`;
}
