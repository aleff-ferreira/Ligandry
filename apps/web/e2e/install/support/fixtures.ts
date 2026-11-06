// Fixtures shared by the journeys that need a computer with parts in different states: the Engines page, the Doctor, and the
// narrow-screen checks. Each builds a contract-shaped document; none reads a file or calls a server.
import { componentsDocs, engineDoc, GB, smoke } from './docs';
import type { DoctorReport, EngineDoc } from './docs';
import { MockApi } from './mock';

export const failingGnina = (): EngineDoc =>
  engineDoc('gnina', 'GNINA', {
    state: 'needs_repair',
    message: 'GNINA cannot start',
    health: { ok: false, version: '1.3.3', code: 'E_LIB_MISSING', message: 'Missing library libcudnn.so.9', missing_libs: ['libcudnn.so.9'], decoded: { library: 'libcudnn.so.9', need: null, have: null, provided_by: 'cuda-dnn' } },
    selftest: smoke({ status: 'failed', title: 'Docked a test molecule' }),
    limits: { max_torsions: null, max_atoms: null, max_atom_types: null, max_grid_points: null, max_edge_A: null, source: 'unknown', engine_version: '1.3.3', checked_at: null, evidence: 'unverified' },
  });

export function engineMock(): MockApi {
  const mock = new MockApi('HF06');
  mock.components = componentsDocs().map((c) =>
    c.id === 'autodock-gpu' ? { ...c, installed: true, state: 'installed' as const, version: { installed: '1.6.0', pinned: '1.6.0', sha256: 'a3f9c2e1b70d4455aa1c93e2f0b8d7c6', source: 'github.com/ccsb-scripps/AutoDock-GPU', installed_at: new Date(Date.now() - 86_400_000).toISOString(), update_available: null }, size_on_disk_bytes: 1.8 * GB } : c.id === 'gnina' ? { ...c, installed: true, state: 'installed_not_working' as const } : c.id === 'cuda-dnn' ? { ...c, installed: false } : c,
  );
  mock.engines = [engineDoc('autodock-gpu', 'AutoDock-GPU'), failingGnina()];
  return mock;
}

export function doctorReport(): DoctorReport {
  return {
    job_id: 'job-doctor',
    at: new Date(Date.now() - 60_000).toISOString(),
    seconds: 6.2,
    worst: 'fix',
    raw: { engines: ['autodock-gpu', 'gnina'], token: 'ghp_aaaaaaaaaaaaaaaaaaaaaaaa' } as unknown as DoctorReport['raw'],
    support_report: ['Ligandry 0.1.0 support report', 'System: Ubuntu 24.04, x86_64', '[fix] gnina: cannot start: missing library libcudnn.so.9', 'Install folder: ~/.ligandry'].join('\n'),
    rows: [
      { id: 'computer', group: 'computer', status: 'ok', title: 'This computer', detail: 'Ubuntu 24.04, 20 GB memory, 444 GB free', fixes: [], smoke_test: null, preflight: null },
      { id: 'gpu', group: 'gpu', status: 'ok', title: 'Graphics card', detail: 'RTX 5070 Laptop, driver 592.02 (CUDA 13.1), 6.9 GB free', fixes: [], smoke_test: null, preflight: null },
      { id: 'autodock-gpu', group: 'engine', status: 'ok', title: 'AutoDock-GPU', detail: 'docked a test molecule in 0.8 s; limits 57 free bonds / 256 atoms (checked just now)', fixes: [], smoke_test: smoke(), preflight: null },
      { id: 'gnina', group: 'engine', status: 'fix', title: 'GNINA', detail: 'cannot start: missing library libcudnn.so.9 -> provided by "GPU libraries (cuda-dnn)"', fixes: [{ id: 'repair', label: 'Repair', kind: 'install', component: 'cuda-dnn' }], smoke_test: null, preflight: null },
      { id: 'prep', group: 'prep', status: 'ok', title: 'Preparation tools', detail: 'prepared 2 test molecules', fixes: [], smoke_test: null, preflight: null },
      { id: 'record', group: 'record', status: 'ok', title: 'Install record', detail: 'consistent', fixes: [], smoke_test: null, preflight: null },
    ],
  };
}
