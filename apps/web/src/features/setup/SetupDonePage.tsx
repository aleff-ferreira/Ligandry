// SETUP.DONE (UX_SPEC 3.6 Done, route /setup/done): "Ligandry is ready." The summary is truthful about a partial outcome
// ("4 of 5 ready. GNINA could not be installed. You can already dock with AutoDock-GPU."), the primary button has focus
// on load, and the page lists exactly the files and links the installation created (AC-DONE-01) and nothing else.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useMemo, useRef } from 'react';
import { componentsQuery, fetchText, systemQuery } from '../../shared/api';
import { formatList } from '../../shared/lib';
import { copy } from '../../shared/messages';
import {
  readRecord,
  saveTextFile,
} from '../../shared/system';
import { Button, EngineChip } from '../../shared/ui';
import { SetupFrame } from './SetupFrame';

const READY = new Set(['installed', 'check_stale', 'update_available']);

export function SetupDonePage() {
  const record = useMemo(() => readRecord(), []);
  const docs = useQuery(componentsQuery());
  const system = useQuery(systemQuery());
  const primary = useRef<HTMLButtonElement | null>(null);

  const all = docs.data ?? [];
  const planned = record.planned.length > 0 ? all.filter((c) => record.planned.includes(c.id)) : all.filter((c) => c.installed);
  const ready = planned.filter((c) => c.installed && READY.has(c.state ?? 'installed'));
  const notReady = planned.filter((c) => !ready.includes(c));
  const engine = ready.find((c) => c.engine_id);
  const name = (c: { title?: string; name: string }) => c.title ?? c.name;
  const prefix = record.prefix ?? system.data?.prefix?.path ?? '';
  const lockPath = record.lock_path ?? (prefix ? `${prefix}/components.lock` : null);
  const loaded = docs.isSuccess;

  useEffect(() => {
    if (loaded) primary.current?.focus();
  }, [loaded]);

  const summary = (() => {
    if (!loaded) return null;
    if (notReady.length === 0) return copy('install.finished.success', { n: ready.length });
    const params = { ok: ready.length, n: planned.length, failed: formatList(notReady.map(name)), engine: engine ? name(engine) : '' };
    return engine ? copy('install.finished.partial', params) : copy('install.finished.partial_no_engine', params);
  })();

  const saveLock = async () => {
    const text = await fetchText('/api/components/lock?format=toml');
    saveTextFile('components.lock', text);
  };

  return (
    <SetupFrame step="done" screen="SETUP.DONE" title={copy('ui.setup.done.title')}>
      {summary ? (
        <p className="text-md text-ink" role="status" data-summary={notReady.length === 0 ? 'all' : 'partial'}>
          {summary}
        </p>
      ) : null}

      {notReady.length > 0 ? (
        <ul className="space-y-2" aria-label={copy('ui.setup.done.not_ready')} data-not-ready="">
          {notReady.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2 border border-line-2 bg-surface-1 px-4 py-3" data-part={c.id}>
              <span className="flex items-center gap-2 font-[500] text-ink">{c.engine_id ? <EngineChip engine={c.engine_id} full /> : name(c)}</span>
              <Link to="/engines/$id" params={{ id: c.engine_id ?? c.id }} className="no-underline">
                <Button size="sm">{copy('ui.setup.done.fix_part')}</Button>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Link to="/examples" className="no-underline">
          <Button ref={primary} variant="primary">
            {copy('ui.setup.done.run_example')}
          </Button>
        </Link>
        <Link to="/screens/new" className="no-underline">
          <Button>{copy('ui.setup.done.start_own')}</Button>
        </Link>
      </div>

      <section className="space-y-2 rounded-2 border border-line-2 bg-surface-1 p-4" aria-labelledby="done-created" data-created="">
        <h2 id="done-created" className="text-sm font-[600] text-ink">
          {copy('ui.setup.done.created_title')}
        </h2>
        <ul className="space-y-1 text-sm text-ink-2">
          <li data-created-item="folder">{copy('ui.setup.done.created_folder', { path: prefix })}</li>
          {record.options?.link_command ? <li data-created-item="command">{copy('ui.setup.done.created_command', { path: copy('ui.setup.done.command_path') })}</li> : null}
          {record.options?.app_menu ? <li data-created-item="menu">{copy('ui.setup.done.created_menu')}</li> : null}
          {record.log_path ? <li data-created-item="log">{copy('ui.setup.done.created_log', { path: record.log_path })}</li> : null}
          {lockPath ? <li data-created-item="lock">{copy('ui.setup.done.created_lock', { path: lockPath })}</li> : null}
        </ul>
        <p className="text-xs text-ink-3">{copy('ui.setup.done.nothing_else')}</p>
        <Button size="sm" onClick={() => void saveLock()}>
          {copy('ui.setup.done.save_lock')}
        </Button>
      </section>
    </SetupFrame>
  );
}
