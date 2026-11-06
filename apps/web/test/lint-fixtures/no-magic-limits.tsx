// FAILS ligandry/no-magic-limits: an engine limit as a literal in the page (UX_SPEC L2).
export function OverLimit({ freeBonds }: { freeBonds: number }) {
  const maxTorsions = 57;
  if (freeBonds > 57) return <span>too many</span>;
  return <span>{maxTorsions}</span>;
}
