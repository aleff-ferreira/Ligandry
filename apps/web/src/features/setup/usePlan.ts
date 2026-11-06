import { normalizePlan, planBody, type SetupSelection } from '../../shared/system';
// The dry-run plan for the current choices (API_CONTRACT 4.8): pure, nothing is written, so Choose and Review can ask
// for it whenever the choices change. The server resolves profile, parts added and left out, dependencies and the
// host's limits into one plan (L11); the page renders it.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, unwrap, type InstallPlan } from '../../shared/api';

export function planKey(selection: SetupSelection) {
  return ['ligandry', 'install', 'plan', JSON.stringify(planBody(selection))] as const;
}

export function usePlan(selection: SetupSelection, enabled = true) {
  return useQuery({
    queryKey: planKey(selection),
    queryFn: async (): Promise<InstallPlan> => normalizePlan(unwrap(await api.POST('/api/install/plan', { body: planBody(selection) }))),
    enabled,
    staleTime: 0,
    gcTime: 30_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
}
