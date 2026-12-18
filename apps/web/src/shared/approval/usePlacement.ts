// @copy-sections: results.approval
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { keys, requestJson } from '../api';
import { formatCount } from '../lib';
import { copy } from '../messages';
import { automatic, assessPlacement, stationLabel, type Choice, type Inventory } from './placement';

export function placementLabel(value: string): string {
  if (value === 'auto') return copy('results.approval.placement.auto');
  const [node, index] = (value.split('@')[0] ?? '').split(':');
  const machine = stationLabel(node ?? '');
  return index === undefined ? machine : machine + ' · ' + copy('results.approval.placement.gpu', { index: formatCount(Number(index)) });
}

/** An operator's hardware choice has a one-job lifetime. Never store it in a shared draft, plan, link or browser preference. */
export function usePlacement(enabled: boolean, engines: readonly string[], scope: string, readyOnly = false) {
  const [selection, setSelection] = useState({ scope, choice: automatic });
  const select = (choice: Choice) => setSelection({ scope, choice });
  const choice = enabled && scope === selection.scope ? selection.choice : automatic;
  const query = useQuery({
    queryKey: keys.operatorDevices(),
    queryFn: async ({ signal }) => (await requestJson<Inventory>('GET', '/api/operator/devices', undefined, { signal })).data,
    enabled,
    staleTime: 3_000,
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const inventory = enabled && !query.error ? query.data : undefined;
  const summary = assessPlacement(inventory, engines, choice, readyOnly);
  const reason = summary.blocked ? copy('results.approval.placement.blocked') : undefined;
  return {
    choice, select, summary, inventory, reason,
    reset: () => select(automatic),
    refresh: () => void query.refetch(),
    fetching: query.isFetching,
    loading: query.isPending,
    label: placementLabel(choice.target),
    pinned: choice.target !== 'auto',
  };
}
