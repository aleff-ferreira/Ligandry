// What a molecule set's `molecule_class` is called on screen. The list and the page of a set showed the stored word (`small_molecule`); a value the server adds
// later is shown as it came, never hidden.
import { copy } from '../../shared/messages';

export function moleculeClassLabel(value: string): string {
  switch (value) {
    case 'small_molecule':
      return copy('ui.molsets.class.small_molecule');
    case 'peptide':
      return copy('ui.molsets.class.peptide');
    case 'pre_prepared':
      return copy('ui.molsets.class.pre_prepared');
    default:
      return value;
  }
}
