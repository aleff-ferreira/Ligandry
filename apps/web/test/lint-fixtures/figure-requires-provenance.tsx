// FAILS ligandry/figure-requires-provenance: every number names where it comes from (UX_SPEC 8.12, L3).
import { Figure } from '../../src/shared/ui';
export function Cell() {
  return <Figure figure={{ state: 'value', value: 1 }} />;
}
