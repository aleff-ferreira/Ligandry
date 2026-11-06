// FAILS ligandry/no-deep-imports: a folder's index.ts is its public surface (UX_SPEC 10.3 rule 2).
import { Figure } from '../../src/shared/ui/Figure';
export const Deep = Figure;
