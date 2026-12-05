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

/** A mark is `<molecule>|<CODE>:<engine>`. The flag part never holds a `|` (a code and an engine id are plain words), so the last `|` ends the molecule's name, and a name may hold any number of them (F178). */
export const understoodKey = (ligand: string, flag: string) => `${ligand}|${flag}`;

function split(key: string): { ligand: string; flag: string } | null {
  const at = key.lastIndexOf('|');
  return at < 0 ? null : { ligand: key.slice(0, at), flag: key.slice(at + 1) };
}

/** The flags understood for one molecule, in the form the audit panel keeps them (`CODE:engine`). */
export function forLigand(all: ReadonlySet<string>, ligand: string): ReadonlySet<string> {
  return new Set([...all].flatMap((key) => {
    const mark = split(key);
    return mark !== null && mark.ligand === ligand ? [mark.flag] : [];
  }));
}

/** The stored marks of one molecule, whole (the ledger prints them for assistive technology). */
export function keysForLigand(all: ReadonlySet<string>, ligand: string): string[] {
  return [...all].filter((key) => split(key)?.ligand === ligand);
}
