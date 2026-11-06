// "I understand" on a heads-up (UX_SPEC 5.7, FX-10, U5): the person has read it. That is a per-viewer convenience kept in the
// browser (try/catch, 10.5); the flag itself is the server's and never leaves the ledger, the badge or the export.
import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { storageGet, storageSet } from '../../shared/lib';

const schema = z.array(z.string());
const storageKey = (draftId: string | null) => `ligandry.flex.understood.${draftId ?? 'none'}`;

export function useUnderstood(draftId: string | null): { all: ReadonlySet<string>; add: (key: string) => void } {
  const [all, setAll] = useState<ReadonlySet<string>>(() => new Set(storageGet(storageKey(draftId), schema) ?? []));
  useEffect(() => {
    setAll(new Set(storageGet(storageKey(draftId), schema) ?? []));
  }, [draftId]);
  const add = useCallback(
    (key: string) => {
      setAll((previous) => {
        const next = new Set(previous).add(key);
        storageSet(storageKey(draftId), [...next]);
        return next;
      });
    },
    [draftId],
  );
  return { all, add };
}

/** The flags understood for one molecule, in the form the audit panel keeps them (`CODE:engine`). */
export function forLigand(all: ReadonlySet<string>, ligand: string): ReadonlySet<string> {
  const prefix = `${ligand}|`;
  return new Set([...all].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)));
}

export const understoodKey = (ligand: string, flag: string) => `${ligand}|${flag}`;
