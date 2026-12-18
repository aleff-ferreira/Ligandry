// On the hosted workstation the button of the Review says what it does: a screen is submitted for approval, not started.
import { describe, expect, it, vi } from 'vitest';
import type { Plan } from '../../../shared/api';

const plan = { can_start: true, molecules: { selected: 1204 }, engines: [{ id: 'autodock-gpu', use: true }, { id: 'gnina', use: true }], start_label: 'Start screening 1,204 molecules from the server' } as unknown as Plan;
const input = { plan, updating: false, stale: false, starting: false };

describe('the label of the launch button', () => {
  it('starts a screen on a local build, in the server\'s own words when it sends them', async () => {
    vi.resetModules();
    vi.doMock('../../../shared/lib/hosted', () => ({ HOSTED: false }));
    const { buildLaunch } = await import('./launch');
    expect(buildLaunch(input).label).toBe('Start screening 1,204 molecules from the server');
    vi.doUnmock('../../../shared/lib/hosted');
  });

  it('submits the screen for approval on the hosted workstation, with what it is made of', async () => {
    vi.resetModules();
    vi.doMock('../../../shared/lib/hosted', () => ({ HOSTED: true }));
    const { buildLaunch } = await import('./launch');
    const launch = buildLaunch(input);
    expect(launch.state).toBe('ready');
    expect(launch.label.startsWith('Submit for approval · ')).toBe(true);
    expect(launch.label).toContain('1,204');
    const direct = buildLaunch({ ...input, direct: true });
    expect(direct.label).not.toContain('Submit for approval');
    const blocked = buildLaunch({ ...input, direct: true, placementReason: 'Device changed' });
    expect(blocked.state).toBe('blocked');
    expect(blocked.reasons[0]?.to).toBe('#compute-placement');
    vi.doUnmock('../../../shared/lib/hosted');
  });
});
