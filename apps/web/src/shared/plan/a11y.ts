// The check behind AC-NEW-04 ("Every disabled control has visible reason text"): which disabled controls under a root do not
// point, with aria-describedby, at text that says why (2.8 Why-not). Used by the component tests of every screen of the journey.
const DISABLED = 'button[disabled], input[disabled], select[disabled], textarea[disabled], [role="radio"][disabled], [role="checkbox"][disabled], [role="switch"][disabled], [aria-disabled="true"]';

/** Descriptions of the disabled controls that give no reason in text. An empty list means every disabled control explains itself. */
export function unexplainedDisabledControls(root: ParentNode): string[] {
  const doc = (root as Node).ownerDocument ?? (root as Document);
  const out: string[] = [];
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(DISABLED))) {
    const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    const reason = ids.map((id) => doc.getElementById(id)?.textContent?.trim() ?? '').join(' ').trim();
    if (reason === '') out.push(`${el.tagName.toLowerCase()}${el.getAttribute('role') ? `[${el.getAttribute('role')}]` : ''} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 60)}"`);
  }
  return out;
}
