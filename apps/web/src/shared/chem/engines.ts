// Engine names for sentences. An engine is named by its chip wherever there is room (8.3); inside a sentence of the
// catalogue the name is plain text, and it comes from the one table of engine tokens, never from a literal here.
import { engines as engineTokens } from '../theme';
import { engineDisplayName, engineKey } from '../ui';

export function engineName(id: string): string {
  const key = engineKey(id);
  return key ? engineTokens[key].name : (engineDisplayName(id) ?? id);
}
