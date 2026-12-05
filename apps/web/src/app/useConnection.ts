// The server connection of UX_SPEC 2.9, as the shell shows it: polls /api/health every 15 s, every 4 s while the server is down, and announces
// `Reconnected.` once it answers again.
//
// The answer of the LATEST attempt decides. TanStack Query keeps the data of an earlier success when a later refetch fails, so `data` and `error`
// are both set while the server is down: reading them as two separate facts (`data && down`, `error && !down`) flips between `down` and
// `Reconnected.` on every render for as long as the outage lasts. The query's own `status` is the one fact: it is `error` from a failed attempt
// until a successful one, and `Reconnected.` is announced on the one transition from down to up.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { healthQuery } from '../shared/api';

export const POLL_MS = { up: 15_000, down: 4_000 } as const;
/** How long `Reconnected.` stays on screen. */
export const RECONNECTED_MS = 4_000;

export function useConnection(initialDown: boolean): { connected: boolean; reconnected: boolean } {
  const [down, setDown] = useState(initialDown);
  const [reconnected, setReconnected] = useState(false);
  const wasDown = useRef(initialDown);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { status } = useQuery({
    ...healthQuery(),
    // Keep the 4 s poll while down: a server that has not answered yet is down when the bootstrap found it so.
    refetchInterval: (query) => (query.state.status === 'error' || (initialDown && query.state.status !== 'success') ? POLL_MS.down : POLL_MS.up),
    retry: false,
  });

  // `pending` is a refetch that has not settled (a query that never succeeded goes back to it while it asks again): it changes nothing.
  useEffect(() => {
    if (status === 'error') setDown(true);
    else if (status === 'success') setDown(false);
  }, [status]);

  useEffect(() => {
    if (wasDown.current && !down) {
      setReconnected(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        setReconnected(false);
      }, RECONNECTED_MS);
    }
    wasDown.current = down;
  }, [down]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return { connected: !down, reconnected };
}
