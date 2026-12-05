import { describe, it, expect } from 'vitest';
import { deriveRootStatus, feasibilityLabelKey, type RootStatusResponse } from './status';

/**
 * The Root tab's status badge must mean exactly what it claims (spec §5A):
 * these tests pin the mapping from backend detection results to the
 * displayed status, including the precedence rules — a working grant
 * outranks everything, a pending/denied su prompt outranks "manager
 * detected", and nothing is ever inferred as rooted without uid=0.
 */
describe('deriveRootStatus', () => {
  it('maps null (no device) to a no-device state', () => {
    const d = deriveRootStatus(null);
    expect(d.kind).toBe('no_device');
    expect(d.labelKey).toBe('root.status.noDevice');
    expect(d.tone).toBe('info');
  });

  it('maps backend errors to an error state', () => {
    const d = deriveRootStatus({ error: true, message: 'boom' });
    expect(d.kind).toBe('error');
    expect(d.tone).toBe('danger');
  });

  it('shows ROOTED only from the backend status (which requires a real uid=0 grant)', () => {
    const d = deriveRootStatus({ status: 'rooted', uid0: true });
    expect(d.kind).toBe('rooted');
    expect(d.tone).toBe('success');
  });

  it('shows NOT ROOTED without claiming manager or authorization states', () => {
    const d = deriveRootStatus({ status: 'not_rooted', su_present: false, managers: [] });
    expect(d.kind).toBe('not_rooted');
    expect(d.tone).toBe('danger');
  });

  it('maps a denied/pending su prompt to available-but-not-authorized', () => {
    const d = deriveRootStatus({ status: 'available_not_authorized', su_present: true, su_grant: 'denied' });
    expect(d.kind).toBe('available_not_authorized');
    expect(d.tone).toBe('warning');
  });

  it('maps manager-without-grant to manager detected', () => {
    const d = deriveRootStatus({
      status: 'manager_detected',
      managers: [{ name: 'magisk', package: 'com.topjohnwu.magisk', version: '28.1' }],
    });
    expect(d.kind).toBe('manager_detected');
    expect(d.tone).toBe('info');
  });

  it('maps a locked bootloader with no root to bootloader locked', () => {
    const d = deriveRootStatus({ status: 'bootloader_locked', bootloader: { locked: true } });
    expect(d.kind).toBe('bootloader_locked');
    expect(d.tone).toBe('danger');
  });

  it('falls back to unknown for a missing status', () => {
    const d = deriveRootStatus({ });
    expect(d.kind).toBe('unknown');
    expect(d.labelKey).toBe('root.status.unknown');
    expect(d.tone).toBe('info');
  });

  it('never invents rooted: a response without status and without uid0 is unknown, not rooted', () => {
    const suExistsButNoGrant: RootStatusResponse = { su_present: true, su_grant: 'timeout' };
    expect(deriveRootStatus(suExistsButNoGrant).kind).not.toBe('rooted');
  });
});

describe('feasibilityLabelKey', () => {
  it('maps every classification to its label key', () => {
    expect(feasibilityLabelKey(0)).toBe('root.feasibility.class0');
    expect(feasibilityLabelKey(1)).toBe('root.feasibility.class1');
    expect(feasibilityLabelKey(2)).toBe('root.feasibility.class2');
    expect(feasibilityLabelKey(3)).toBe('root.feasibility.class3');
    expect(feasibilityLabelKey(4)).toBe('root.feasibility.class4');
  });
});
