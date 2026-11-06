import { describe, expect, it } from 'vitest';
import { planFixtures as f } from '../../../shared/plan';
import { blockReasons, buildLaunch, remainderOpen, skipsOf } from './launch';

// The launch bar of NEW.REVIEW (UX_SPEC 4.6): five states, and a label that always names the consequence.

const idle = { updating: false, stale: false, starting: false };
const withSkips = (n: number) => {
  const plan = f.planDoc();
  return { ...plan, engines: plan.engines.map((e, i) => (i === 0 ? { ...e, counts: { ...e.counts, skipped: n, will_dock: 1198 - n } } : e)) };
};

describe('buildLaunch', () => {
  it('is Ready, with the molecules, the engines and the duration, when the Plan can start', () => {
    const plan = f.planDoc({ estimates: { ...f.planDoc().estimates, seconds: { low: 13800, high: 13800 }, evidence: 'estimate' } });
    const launch = buildLaunch({ plan, ...idle });
    expect(launch.state).toBe('ready');
    expect(launch.label).toBe('Start screening 1,198 molecules · 2 engines · about 3 h 50 min');
  });

  it('leaves the duration out when the Plan gives no evidence for it (UX_SPEC 4.6)', () => {
    const plan = f.planDoc({ estimates: { ...f.planDoc().estimates, seconds: null } });
    expect(buildLaunch({ plan, ...idle }).label).toBe('Start screening 1,198 molecules · 2 engines');
  });

  it('says 1 molecule and 1 engine in the singular', () => {
    const plan = f.planDoc({ molecules: { ...(f.planDoc().molecules as NonNullable<ReturnType<typeof f.planDoc>['molecules']>), selected: 1 }, engines: [f.planEngine('gnina')], estimates: { ...f.planDoc().estimates, seconds: null } });
    expect(buildLaunch({ plan, ...idle }).label).toBe('Start screening 1 molecule · 1 engine');
  });

  it('AC-NEW.REVIEW-03: names the skip count and the engine when molecules will be skipped', () => {
    const launch = buildLaunch({ plan: withSkips(3), ...idle });
    expect(launch.state).toBe('ready_skips');
    expect(launch.label).toBe('Start screening 1,198 molecules (3 will be skipped for AutoDock-GPU)');
  });

  it('names every engine that skips when more than one does', () => {
    const plan = withSkips(3);
    plan.engines = plan.engines.map((e) => (e.id === 'gnina' ? { ...e, counts: { ...e.counts, skipped: 2 } } : e));
    expect(buildLaunch({ plan, ...idle }).label).toBe('Start screening 1,198 molecules (skipped: 3 for AutoDock-GPU, 2 for GNINA)');
  });

  it('uses the label the server wrote, which is the final copy of the launch bar (L11)', () => {
    const plan = { ...withSkips(3), start_label: 'Start screening 1,198 molecules (3 will be skipped for AutoDock-GPU)' };
    expect(buildLaunch({ plan, ...idle }).label).toBe(plan.start_label);
  });

  it('is Blocked, counting what is open in the specified words, when the server says it cannot start', () => {
    const missing = f.planEngine('vina-gpu', { status: 'not_installed' });
    const plan = f.planDoc({ can_start: false, decisions: [f.overLimitDecision(), f.msaDecision()], engines: [f.planEngine('autodock-gpu'), missing] });
    const launch = buildLaunch({ plan, ...idle });
    expect(launch.state).toBe('blocked');
    expect(launch.label).toBe('Start blocked: 2 decisions to make, 1 engine missing');
    expect(launch.reasons.map((r) => [r.kind, r.to])).toEqual([['decisions', '#decisions'], ['engines', '/screens/new/engines']]);
  });

  it('counts problems and an audit still running, and always gives a reason', () => {
    const blocker = f.notice('X', 'blocker', 'A blocker');
    const running = { ...f.planDoc().flexibility, audit: { ...f.planDoc().flexibility.audit, status: 'running' as const, audited: 400, of: 1198 } };
    const plan = f.planDoc({ can_start: false, blockers: [blocker], flexibility: running });
    expect(buildLaunch({ plan, ...idle }).label).toBe('Start blocked: 1 problem to fix, the molecules are still being checked');
    const bare = f.planDoc({ can_start: false });
    expect(blockReasons(bare).map((r) => r.kind)).toEqual(['other']);
  });

  it('asks the question about the unchecked remainder of a sampled audit while it is open (AC-NEW.REVIEW-06)', () => {
    const sampled = { ...f.planDoc().flexibility, audit: { status: 'sampled' as const, method: 'stratified_sample' as const, audited: 500, of: 16212, seed: 7, remaining_policy: null, job_id: null, seconds: 30 } };
    const plan = f.planDoc({ can_start: false, flexibility: sampled });
    expect(remainderOpen(plan)).toBe(true);
    expect(buildLaunch({ plan, ...idle }).label).toBe('Start blocked: 1 question about the molecules not checked yet');
    const answered = f.planDoc({ flexibility: { ...sampled, audit: { ...sampled.audit, remaining_policy: 'skip_and_list' } } });
    expect(remainderOpen(answered)).toBe(false);
  });

  it('says Checking the plan while an edit is being planned, and The plan changed once the server called it stale', () => {
    expect(buildLaunch({ plan: f.planDoc(), updating: true, stale: false, starting: false })).toMatchObject({ state: 'computing', label: 'Checking the plan...' });
    expect(buildLaunch({ plan: f.planDoc(), updating: false, stale: true, starting: false })).toMatchObject({ state: 'stale', label: 'The plan changed. Review the changes.' });
  });

  it('says Starting while the request is on its way, above every other state', () => {
    expect(buildLaunch({ plan: f.planDoc({ can_start: false }), updating: true, stale: true, starting: true })).toMatchObject({ state: 'starting', label: 'Starting...' });
  });

  it('lists who skips what', () => {
    expect(skipsOf(withSkips(3))).toEqual([{ id: 'autodock-gpu', name: 'AutoDock-GPU', skipped: 3 }]);
    expect(skipsOf(f.planDoc())).toEqual([]);
  });
});
