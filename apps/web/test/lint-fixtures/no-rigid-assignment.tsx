// FAILS ligandry/no-rigid-assignment: only RigidAcknowledgement may choose that mode (UX_SPEC U3).
export function makeOptions() {
  return { mode: 'rigid', freeze: [] };
}
