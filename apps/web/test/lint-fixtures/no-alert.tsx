// FAILS ligandry/no-alert: no modal alerts (UX_SPEC 1.5).
export function Ask() {
  if (confirm('go on?')) alert('done');
  return null;
}
