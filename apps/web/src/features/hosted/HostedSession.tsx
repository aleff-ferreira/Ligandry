// Asks the gateway who is signed in, once the interface is on the hosted workstation, and tells the shell: the rail then offers My submissions, and to an operator the
// operator's page with the number of jobs that wait. A local program answers 404 and nothing is added. It renders nothing.
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useShellSlots } from '../../shared/shell';
import { hostedSessionQuery, OPERATOR_POLL_MS, operatorOverviewQuery } from './client';

export function HostedSession() {
  const set = useShellSlots((s) => s.set);
  const session = useQuery(hostedSessionQuery());
  const operator = session.data?.operator === true;
  const overview = useQuery({ ...operatorOverviewQuery(), enabled: operator, refetchInterval: OPERATOR_POLL_MS, refetchOnWindowFocus: true });
  const placement = operator && session.data?.placement === true;
  const approval = session.data?.approval;
  const pending = overview.data?.queue.pending ?? 0;
  const known = session.data !== undefined;
  useEffect(() => {
    set({ hosted: known ? { operator, pending, placement, approval } : null });
  }, [set, known, operator, pending, placement, approval]);
  useEffect(() => () => set({ hosted: null }), [set]);
  return null;
}
