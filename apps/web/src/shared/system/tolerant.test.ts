// The tolerant readers (shared/system/tolerant.ts): a server that lags the contract leaves out a list or an object, and
// the screens still render what is there. Nothing is invented.
import { describe, expect, it } from 'vitest';
import { asSystemStep, normalizeDoctor, normalizeInstall, normalizePlan, normalizePreflight, normalizeProfiles } from './tolerant';
import type { DoctorReport, InstallPlan, InstallState, PreflightDoc, ProfileDoc } from './types';

describe('asSystemStep', () => {
  it('accepts a step with a command and refuses anything else', () => {
    expect(asSystemStep({ command: { text: 'sudo apt-get install -y git', needs_root: true }, lines: [{ package: 'git', why: 'x', needed_by: [] }] })?.command.text).toContain('git');
    expect(asSystemStep({ needed: false, title: null, commands: [] })).toBeNull();
    expect(asSystemStep(false)).toBeNull();
    expect(asSystemStep(null)).toBeNull();
  });
});

describe('the normalisers', () => {
  it('fill the lists a check, a plan, an install, a profile and a report may leave out', () => {
    const preflight = normalizePreflight({ checks: [{ id: 'P01', group: 'computer', status: 'ok', title: 't', detail: 'd' }], system_step: { needed: false } } as unknown as PreflightDoc);
    expect(preflight.checks[0]).toMatchObject({ fixes: [], blocks: [], measured: {}, state_id: null });
    expect(preflight.system_step).toBeNull();
    expect(preflight.prefix.problems).toEqual([]);

    const plan = normalizePlan({ components: [{ id: 'a', steps: undefined }], disk: { free_bytes: 1 } } as unknown as InstallPlan);
    expect(plan.components[0]).toMatchObject({ included_because: [], steps: [] });
    expect(plan.disk.by_mount).toEqual([]);
    expect(plan.prerequisites.system_step).toBeNull();
    expect(plan.blockers).toEqual([]);
    expect(plan.sites_offline).toBe(false);
    expect(plan.slow_network).toBeNull();

    const install = normalizeInstall({ id: 'i', status: 'running', components: [{ id: 'c' }], needs_input: false } as unknown as InstallState);
    expect(install.components[0]).toMatchObject({ steps: [], title: 'c', error: null });
    expect(install.needs_input).toBeNull();
    expect(install.progress.fraction).toBeNull();

    expect(normalizeProfiles({ profiles: [{ id: 'starter' }] } as unknown as ProfileDoc).profiles[0]).toMatchObject({ added_because: [], components: [], available: true });

    const doctor = normalizeDoctor({ checked_at: '2026-11-06T12:00:00Z', rows: [{ id: 'x' }] } as unknown as DoctorReport);
    expect(doctor.rows[0]).toMatchObject({ fixes: [], smoke_test: null });
    expect(doctor.raw).toEqual({});
    expect(doctor.at).toBe('2026-11-06T12:00:00Z');
  });
});
