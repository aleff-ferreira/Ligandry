// The live half of the install screen (UX_SPEC 3.6 Install, 10.6): the snapshot is the truth and is polled; the event
// stream brings the log lines and tells the page when something structural happened so it asks again at once. One
// stream per page scope, closed when the install is over. A closed or broken stream never changes what is shown: the
// next poll does.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, keys, openStream, unwrap, type StreamState } from '../../shared/api';
import type { InstallState, LogLine } from '../../shared/system';

const STRUCTURAL = new Set([
  'component.started',
  'component.finished',
  'step.started',
  'step.finished',
  'step.retrying',
  'step.stalled',
  'rollback.started',
  'rollback.finished',
  'needs_input',
  'install.paused',
  'install.resumed',
  'install.finished',
  'error',
]);
const LIVE_CAP = 5_000;

export function isActive(status: InstallState['status'] | undefined): boolean {
  return status === 'running' || status === 'paused' || status === 'needs_input' || status === 'cancelling';
}

/**
 * How long the install has worked, in seconds, from the server's own timings: what its finished steps took plus how long the running step has
 * run so far (`progress.elapsed_s`, measured there with a monotonic clock). Never this browser's clock minus a timestamp the server wrote: the
 * two clocks disagree after a sleep and on WSL2, and a long build would show time that did not pass.
 */
export function installWorkedSeconds(install: InstallState): number {
  let seconds = 0;
  for (const component of install.components) {
    for (const step of component.steps) {
      seconds += step.status === 'running' || step.status === 'retrying' ? (step.progress.elapsed_s ?? 0) : (step.duration_s ?? 0);
    }
  }
  return seconds;
}

export interface InstallStreamResult {
  /** Lines that arrived on the stream, keyed by their line number in the log file. */
  lines: Map<number, LogLine>;
  state: StreamState | null;
  /** The command of the step that is running, for the details drawer. */
  command: string[] | null;
}

export function useInstallStream(id: string | null, snapshot: InstallState | undefined): InstallStreamResult {
  const queryClient = useQueryClient();
  const [lines, setLines] = useState<Map<number, LogLine>>(() => new Map());
  const [state, setState] = useState<StreamState | null>(null);
  const [command, setCommand] = useState<string[] | null>(null);
  const first = useRef(snapshot);
  if (!first.current && snapshot) first.current = snapshot;
  const active = id !== null && isActive(snapshot?.status);
  const ready = snapshot !== undefined;

  const refresh = useCallback(() => {
    if (id) void queryClient.invalidateQueries({ queryKey: keys.install(id) });
  }, [id, queryClient]);

  useEffect(() => {
    if (!id || !active || !ready) return;
    const handle = openStream({
      url: `/api/install/${id}/events`,
      scope: 'install',
      after: first.current?.last_event_seq,
      epoch: first.current?.epoch,
      onState: (next) => setState(next),
      onResync: refresh,
      onEvents: (events) => {
        let structural = false;
        const added: LogLine[] = [];
        for (const event of events) {
          if (event.type === 'step.log') {
            event.lines.forEach((text, i) => added.push({ id: event.offset + i, text, component: event.component, stream: event.stream }));
          } else if (event.type === 'step.started') {
            setCommand(event.command);
          }
          if (STRUCTURAL.has(event.type)) structural = true;
        }
        if (added.length > 0) {
          setLines((previous) => {
            const next = new Map(previous);
            for (const line of added) next.set(Number(line.id), line);
            while (next.size > LIVE_CAP) {
              const oldest = next.keys().next();
              if (oldest.done) break;
              next.delete(oldest.value);
            }
            return next;
          });
        }
        if (structural) refresh();
      },
    });
    return () => handle.close();
  }, [id, active, ready, refresh]);

  return { lines, state, command };
}

// ---- the log file, read in pages (API_CONTRACT 4.11) ----------------------------------------------------------------------------
const PAGE = 500;

export interface InstallLogHistory {
  lines: Map<number, string>;
  /** Lines before the first one loaded exist on the server. */
  hasOlder: boolean;
  loadOlder: () => void;
  loading: boolean;
}

export function useInstallLogHistory(id: string | null, enabled: boolean, component: string, stream: string): InstallLogHistory {
  const [older, setOlder] = useState<Map<number, string>>(() => new Map());
  const [loadingOlder, setLoadingOlder] = useState(false);
  const filters = { ...(component ? { component } : {}), ...(stream ? { stream } : {}) };
  const tail = useQuery({
    queryKey: ['ligandry', 'install', id, 'log', component, stream],
    enabled: enabled && id !== null,
    staleTime: 0,
    queryFn: async () => {
      const path = { id: id ?? '' };
      let page = unwrap(await api.GET('/api/install/{id}/log', { params: { path, query: { ...filters, offset: 0, limit: PAGE } } }));
      if (page.total > page.next_offset) page = unwrap(await api.GET('/api/install/{id}/log', { params: { path, query: { ...filters, offset: Math.max(0, page.total - PAGE), limit: PAGE } } }));
      return page;
    },
  });
  useEffect(() => setOlder(new Map()), [id, component, stream]);

  const lines = new Map<number, string>(older);
  tail.data?.lines.forEach((text, i) => lines.set((tail.data?.offset ?? 0) + i, text));
  const first = lines.size > 0 ? Math.min(...lines.keys()) : 0;

  const loadOlder = () => {
    if (!id || first <= 0) return;
    setLoadingOlder(true);
    const offset = Math.max(0, first - PAGE);
    api
      .GET('/api/install/{id}/log', { params: { path: { id }, query: { ...filters, offset, limit: first - offset } } })
      .then((r) => {
        const page = unwrap(r);
        setOlder((previous) => {
          const next = new Map(previous);
          page.lines.forEach((text, i) => next.set(page.offset + i, text));
          return next;
        });
      })
      .finally(() => setLoadingOlder(false));
  };

  return { lines, hasOlder: first > 0, loadOlder, loading: tail.isPending || loadingOlder };
}
