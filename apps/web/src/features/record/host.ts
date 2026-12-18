// The computer fingerprint of a Record (API_CONTRACT 2.8: arch, system version, GPU names, driver).
// Records sealed before F260 was fixed list the detection document's GPU objects in `gpus` and have a null `driver`
// (the driver is on the first GPU); current ones list names. Both are read, so no sealed Record prints [object Object].

type GpuItem = string | { name?: string | null; driver?: string | null } | null | undefined;

export interface RecordHost {
  arch?: string | null;
  distro?: string | null;
  distro_version?: string | null;
  gpus?: GpuItem[] | null;
  driver?: string | null;
}

function gpuName(gpu: GpuItem): string | null {
  if (typeof gpu === 'string') return gpu.trim() || null;
  return typeof gpu?.name === 'string' && gpu.name.trim() ? gpu.name.trim() : null;
}

/** The driver the Record states, else the first GPU's own. */
function hostDriver(host: RecordHost): string | null {
  if (host.driver) return host.driver;
  for (const gpu of host.gpus ?? []) {
    if (gpu && typeof gpu === 'object' && gpu.driver) return gpu.driver;
  }
  return null;
}

/** `x86_64 · 24.04 · NVIDIA GeForce RTX 5070 Laptop GPU · driver 592.02`; what is not recorded is left out. */
export function hostLine(host: RecordHost): string {
  const driver = hostDriver(host);
  return [host.arch, host.distro_version || host.distro, ...(host.gpus ?? []).map(gpuName), driver ? `driver ${driver}` : null]
    .filter(Boolean)
    .join(' · ');
}

/** A receipt describes assignment, including batches stopped before returning.
 * Older records have no receipt. Never infer execution from the coordinator GPU. */
export interface Assignment {
  unit: string;
  node: string;
  gpu?: { name: string; index: number; driver: string };
  checked?: number;
  runtime?: string;
  requested?: string;
}

export function assignmentsOf(value: unknown): Assignment[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const rows: Assignment[] = [];
  for (const [unit, raw] of Object.entries(value)) {
    if (!raw || typeof raw !== 'object') continue;
    const { node, gpu, runtime, gpu_checked_at: checked } = raw;
    if (typeof node !== 'string' || !/^[a-z][a-z0-9-]{0,23}$/.test(node)) continue;
    const requested = typeof raw.requested === 'string' && /^[a-z][a-z0-9-]{0,23}(?::[0-9]{1,2})?$/.test(raw.requested) ? raw.requested : undefined;
    if (node === 'coordinator' && !gpu) {
      rows.push({ unit, node });
      continue;
    }
    if (typeof gpu?.name !== 'string' || !Number.isInteger(gpu.index) || gpu.index < 0 || typeof gpu.driver !== 'string') continue;
    rows.push({
      unit, node, gpu, requested,
      runtime: typeof runtime === 'string' && /^sha256:[0-9a-f]{64}$/.test(runtime) ? runtime : undefined,
      checked: Number.isSafeInteger(checked) && checked > 0 && checked < 8640000000000 ? checked : undefined,
    });
  }
  return rows;
}
