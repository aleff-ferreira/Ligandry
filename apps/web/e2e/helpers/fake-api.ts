// Starting, selecting and stopping the fake API from a spec (UX_SPEC 13.1, 13.4). The Playwright config already
// starts one server for the suite; these helpers pick the scenario for a test and, when a test needs its own server
// (a different port, a crash, a restart), start and stop one.
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';

// `import.meta.dirname` because Playwright loads the specs as ES modules (Node 22).
export const FAKE_ROOT = resolve(import.meta.dirname, '../..');

export type HostFixture =
  | 'HF01' | 'HF02' | 'HF03' | 'HF04' | 'HF05' | 'HF06' | 'HF07'
  | 'HF08' | 'HF09' | 'HF10' | 'HF11' | 'HF12' | 'HF13' | 'HF14';

export type ScenarioName =
  | 'fresh' | 'installing' | 'interrupted_install' | 'ready' | 'running' | 'interrupted_run' | 'draft_decisions' | 'screens' | 'attention';

export type FaultName =
  | 'disk_full' | 'net_down' | 'build_fail' | 'checksum' | 'glibc_old' | 'driver_old' | 'no_git' | 'slow_net'
  | 'host_down' | 'state_corrupt' | 'stale_lock' | 'step_killed' | 'gpu_changed' | 'port_busy' | 'cancel'
  | 'no_session' | 'token_used' | 'home_down' | 'validity_missing' | 'frozen_moved' | 'frozen_unmeasured';

export interface Scenario {
  host?: HostFixture;
  state?: ScenarioName;
  fault?: FaultName | FaultName[];
}

/** The query string the fake API reads; it then keeps the selection in cookies for the page's own calls. */
export function scenarioQuery(scenario: Scenario = {}): string {
  const p = new URLSearchParams();
  if (scenario.host) p.set('host', scenario.host);
  if (scenario.state) p.set('state', scenario.state);
  const fault = scenario.fault ? (Array.isArray(scenario.fault) ? scenario.fault : [scenario.fault]) : [];
  if (fault.length > 0) p.set('fault', fault.join(','));
  const text = p.toString();
  return text ? `?${text}` : '';
}

/** Tells the running fake API which scenario the next page load gets, without navigating the page under test. */
export async function selectScenario(page: Page, scenario: Scenario): Promise<void> {
  const response = await page.request.post(`/__fake/select${scenarioQuery(scenario)}`, { data: scenario });
  if (!response.ok()) throw new Error(`the fake API refused the scenario: ${response.status()}`);
}

export interface FakeServer {
  origin: string;
  stop: () => Promise<void>;
}

/** A fake API of this test's own, for a spec that needs to stop or restart the server (the reconnect banner of 2.9). */
export async function startFakeApi(options: { port: number; staticDir?: string } & Scenario): Promise<FakeServer> {
  const args = ['fake-api/server.mjs', '--port', String(options.port)];
  if (options.staticDir) args.push('--static', options.staticDir);
  if (options.host) args.push('--host', options.host);
  if (options.state) args.push('--state', options.state);
  if (options.fault) args.push('--fault', Array.isArray(options.fault) ? options.fault.join(',') : options.fault);
  const child: ChildProcess = spawn(process.execPath, args, { cwd: FAKE_ROOT, stdio: 'ignore' });
  const origin = `http://127.0.0.1:${options.port}`;
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      const response = await fetch(`${origin}/api/health`);
      if (response.ok) break;
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`the fake API did not answer on ${origin}`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return {
    origin,
    stop: () =>
      new Promise<void>((done) => {
        child.once('exit', () => done());
        child.kill('SIGTERM');
        setTimeout(() => {
          child.kill('SIGKILL');
          done();
        }, 3000);
      }),
  };
}
