const key = 'ligandry.protonation.drawing.v1';

/** Only a user-requested handoff writes a drawing. It stays in this local browser tab. */
export function storeDrawing(mol: string) {
  sessionStorage.setItem(key, mol);
}
export function transferredDrawing() {
  try { return sessionStorage.getItem(key) || undefined; }
  catch { return undefined; }
}
export function finishTransfer() {
  try { sessionStorage.removeItem(key); }
  catch { /* The browser can disable tab storage between visits. */ }
}
