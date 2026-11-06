// Display names of engines by id, for sentences that name them (`Affects 3 molecules, AutoDock-GPU`). The Plan's own engines carry
// names; before the Plan exists, or when it lacks them, the engine list the whole interface already holds does.
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { enginesQuery, type Plan } from '../api';

export function useEngineNames(plan?: Plan | null): (id: string) => string {
  const engines = useQuery(enginesQuery());
  const names = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of engines.data ?? []) map.set(e.id, e.name);
    for (const e of plan?.engines ?? []) if (e.name) map.set(e.id, e.name);
    return map;
  }, [engines.data, plan?.engines]);
  return (id: string) => names.get(id) ?? id;
}
