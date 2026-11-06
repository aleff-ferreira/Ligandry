// FAILS ligandry/no-raw-tofixed: number formatting lives in shared/lib/format.ts only (UX_SPEC 8.11).
export function Score({ value }: { value: number }) {
  return <span>{value.toFixed(1)}</span>;
}
