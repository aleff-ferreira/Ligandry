// Plain statistics the pages share, with no chart and no message in them.

/** The value below which `fraction` of the finite values lie (linear between neighbours); null when there are none. */
export function quantile(values: readonly (number | null)[], fraction: number): number | null {
  const sorted = values.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const at = Math.min(1, Math.max(0, fraction)) * (sorted.length - 1);
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return (sorted[lo] as number) + ((sorted[hi] as number) - (sorted[lo] as number)) * (at - lo);
}
