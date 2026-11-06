// FAILS ligandry/copy-id-exists: every user-visible string comes from the catalogue (UX_SPEC 9.4).
import { copy } from '../../src/shared/messages';
export function Title() {
  return <h1>{copy('ui.this.id.does.not.exist')}</h1>;
}
