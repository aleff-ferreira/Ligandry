// SETTINGS (UX_SPEC 7.4): every setting is read from and written to `GET/PUT /api/settings`; nothing here is a
// scientific default. Appearance applies at once without a reload (AC-SETTINGS-01); enabling LAN access shows the
// token once with its warning (AC-SETTINGS-02); Privacy lists every feature that contacts a host and what it sends
// (AC-SETTINGS-03). A control whose backend is not in this version is disabled with its reason, never hidden (0.6).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import licences from '../../generated/licenses.json';
import { api, asAppError, keys, settingsQuery, systemQuery, type SettingsDoc } from '../../shared/api';
import { formatBytes, formatInteger } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { PoliciesEditor } from '../../shared/plan';
import { useAppearanceWriter, useBreadcrumb, useUiStore } from '../../shared/shell';
import {
  Button,
  Checkbox,
  CopyField,
  Dialog,
  ErrorPanel,
  NumberField,
  SegmentedControl,
  Select,
  Skeleton,
  Slider,
  Switch,
  TextField,
  cn,
} from '../../shared/ui';

const SECTIONS = ['appearance', 'computer', 'storage', 'network', 'privacy', 'policies', 'advanced', 'about'] as const;
type Section = (typeof SECTIONS)[number];

const SECTION_LABEL: Record<Section, () => string> = {
  appearance: () => copy('ui.settings.section.appearance'),
  computer: () => copy('ui.settings.section.computer'),
  storage: () => copy('ui.settings.section.storage'),
  network: () => copy('ui.settings.section.network'),
  privacy: () => copy('ui.settings.section.privacy'),
  policies: () => copy('ui.settings.section.policies'),
  advanced: () => copy('ui.settings.section.advanced'),
  about: () => copy('ui.settings.section.about'),
};

/** One writer for every section: a JSON merge patch to PUT /api/settings, whose answer replaces the cached document. */
function useSettingsWriter() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (patch: Record<string, unknown>) => {
      const r = await api.PUT('/api/settings', { body: patch as never });
      return r.data as (SettingsDoc & { lan_token?: string }) | undefined;
    },
    onSuccess: (data) => {
      if (data) queryClient.setQueryData(keys.settings(), data);
    },
  });
}

function Row({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('border-b border-line py-4 last:border-0', className)}>{children}</div>;
}

function Appearance() {
  const ui = useUiStore();
  const write = useAppearanceWriter();
  const a = ui.appearance;
  return (
    <div>
      <Row>
        <SegmentedControl
          label={copy('ui.settings.appearance.theme')}
          value={a.theme}
          onChange={(v) => write({ theme: v as typeof a.theme })}
          options={[
            { value: 'auto', label: copy('ui.settings.appearance.theme_auto') },
            { value: 'dark', label: copy('ui.settings.appearance.theme_dark') },
            { value: 'light', label: copy('ui.settings.appearance.theme_light') },
          ]}
        />
        <p className="mt-1 text-sm text-ink-2">{copy('ui.settings.appearance.theme_help')}</p>
      </Row>
      <Row>
        <SegmentedControl
          label={copy('ui.settings.appearance.layout')}
          value={a.layout}
          onChange={(v) => write({ layout: v as typeof a.layout })}
          options={[
            { value: 'guided', label: copy('ui.settings.appearance.layout_guided') },
            { value: 'workbench', label: copy('ui.settings.appearance.layout_workbench') },
          ]}
        />
        <p className="mt-1 text-sm text-ink-2">{copy('ui.settings.appearance.layout_help')}</p>
      </Row>
      <Row>
        <SegmentedControl
          label={copy('ui.settings.appearance.home_shows')}
          value={a.home}
          onChange={(v) => write({ home: v as typeof a.home })}
          options={[
            { value: 'next_step', label: copy('ui.settings.appearance.home_next') },
            { value: 'bridge', label: copy('ui.settings.appearance.home_bridge'), disabledReason: a.layout === 'workbench' ? undefined : copy('ui.settings.appearance.home_help') },
          ]}
        />
        <p className="mt-1 text-sm text-ink-2">{copy('ui.settings.appearance.home_help')}</p>
      </Row>
      <Row>
        <SegmentedControl
          label={copy('ui.settings.appearance.density')}
          value={a.density}
          onChange={(v) => write({ density: v as typeof a.density })}
          options={[
            { value: 'comfortable', label: copy('ui.settings.appearance.density_comfortable') },
            { value: 'compact', label: copy('ui.settings.appearance.density_compact') },
          ]}
        />
        <p className="mt-1 text-sm text-ink-2">{copy('ui.settings.appearance.density_help')}</p>
      </Row>
      <Row>
        <SegmentedControl
          label={copy('ui.settings.appearance.motion')}
          value={a.motion}
          onChange={(v) => write({ motion: v as typeof a.motion })}
          options={[
            { value: 'auto', label: copy('ui.settings.appearance.motion_auto') },
            { value: 'reduce', label: copy('ui.settings.appearance.motion_reduce') },
          ]}
        />
        <p className="mt-1 text-sm text-ink-2">{copy('ui.settings.appearance.motion_help')}</p>
      </Row>
      <Row>
        <Slider
          label={copy('ui.settings.appearance.text_size')}
          help={copy('ui.settings.appearance.text_size_help')}
          value={a.text_size_pct}
          onChange={(v) => write({ text_size_pct: v })}
          min={85}
          max={150}
          step={5}
          unit="%"
        />
      </Row>
      <Row>
        <Switch label={copy('ui.settings.appearance.patterns')} help={copy('ui.settings.appearance.patterns_help')} checked={a.patterns} onChange={(v) => write({ patterns: v })} />
      </Row>
      <Row>
        <Switch label={copy('ui.settings.appearance.contrast')} help={copy('ui.settings.appearance.contrast_help')} checked={a.more_contrast} onChange={(v) => write({ more_contrast: v })} />
      </Row>
      <Row>
        <Switch
          label={copy('ui.settings.appearance.shortcuts')}
          help={copy('ui.settings.appearance.shortcuts_help')}
          checked={a.single_key_shortcuts}
          onChange={(v) => write({ single_key_shortcuts: v })}
        />
      </Row>
      <Row>
        <Switch
          label={copy('ui.settings.appearance.provenance')}
          help={copy('ui.settings.appearance.provenance_help')}
          checked={ui.showProvenance}
          onChange={ui.setShowProvenance}
        />
        <p className="mt-1 text-xs text-ink-3">{copy('ui.settings.local_only')}</p>
      </Row>
    </div>
  );
}

function Computer({ doc }: { doc: SettingsDoc }) {
  const queryClient = useQueryClient();
  const write = useSettingsWriter();
  const system = useQuery(systemQuery());
  const detected = doc.computer.detected;
  return (
    <div>
      <Row>
        <h2 className="mb-2 text-sm font-[500] text-ink">{copy('ui.settings.computer.gpus')}</h2>
        {detected.gpus.length === 0 ? (
          <p className="text-sm text-ink-2">{copy('ui.settings.computer.no_gpu')}</p>
        ) : (
          <ul className="space-y-2">
            {detected.gpus.map((gpu) => (
              <li key={gpu.id}>
                <Checkbox
                  label={
                    <span>
                      {gpu.name}{' '}
                      <span className="num text-ink-3">
                        {formatBytes(gpu.memory_mb * 1024 ** 2)}
                        {gpu.memory_free_mb === null ? null : <> ({formatBytes(gpu.memory_free_mb * 1024 ** 2)})</>}
                      </span>
                    </span>
                  }
                  checked={doc.computer.gpus_allowed.length === 0 || doc.computer.gpus_allowed.includes(gpu.id)}
                  onChange={(on) => {
                    const allowed = new Set(doc.computer.gpus_allowed.length === 0 ? detected.gpus.map((g) => g.id) : doc.computer.gpus_allowed);
                    if (on) allowed.add(gpu.id);
                    else allowed.delete(gpu.id);
                    write.mutate({ computer: { gpus_allowed: [...allowed] } });
                  }}
                  help={copy('ui.settings.computer.source', { source: gpu.source })}
                />
              </li>
            ))}
          </ul>
        )}
        <Button
          className="mt-3"
          size="sm"
          loading={system.isFetching}
          onClick={() => void queryClient.invalidateQueries({ queryKey: keys.system() })}
        >
          {copy('ui.settings.computer.detect_again')}
        </Button>
      </Row>
      <Row>
        <NumberField
          label={copy('ui.settings.computer.threads')}
          help={copy('ui.settings.computer.threads_help')}
          value={doc.computer.cpu_thread_limit}
          onChange={(v) => (v === null ? undefined : write.mutate({ computer: { cpu_thread_limit: v } }))}
          min={1}
          max={detected.threads}
        />
        <p className="mt-1 text-xs text-ink-3">{copy('ui.settings.computer.source', { source: detected.source })}</p>
      </Row>
    </div>
  );
}

function Storage({ doc }: { doc: SettingsDoc }) {
  return (
    <div>
      <Row>
        <h2 className="mb-2 text-sm font-[500] text-ink">{copy('ui.settings.storage.install_folder')}</h2>
        <CopyField what={copy('ui.settings.storage.install_folder')} value={doc.storage.prefix} />
      </Row>
      <Row>
        <h2 className="mb-2 text-sm font-[500] text-ink">{copy('ui.settings.storage.data_folder')}</h2>
        <CopyField what={copy('ui.settings.storage.data_folder')} value={doc.storage.data_dir} />
        <p className="mt-1 text-sm text-ink-2">{copy('ui.settings.storage.data_folder_help')}</p>
      </Row>
      <Row>
        <h2 className="mb-2 text-sm font-[500] text-ink">{copy('ui.settings.storage.cache')}</h2>
        <CopyField what={copy('ui.settings.storage.cache')} value={doc.storage.cache_dir} />
      </Row>
      <Row>
        <h2 className="mb-2 text-sm font-[500] text-ink">{copy('ui.settings.storage.upload_folders')}</h2>
        <ul className="mono space-y-1 text-sm text-ink-2">
          {doc.storage.upload_roots.map((root) => (
            <li key={root.id}>{root.path}</li>
          ))}
        </ul>
      </Row>
    </div>
  );
}

function Network({ doc }: { doc: SettingsDoc }) {
  const write = useSettingsWriter();
  const n = doc.network;
  const [proxy, setProxy] = useState(n.proxy_url ?? '');
  const [noProxy, setNoProxy] = useState(n.no_proxy ?? '');
  // The answer of POST /api/network/test has no response model in the committed contract yet (W9 adds it with B2's
  // endpoint); the page reads only what it needs and shows nothing it did not receive.
  const test = useMutation({
    mutationFn: async () => {
      const r = await api.POST('/api/network/test', { body: {} as never });
      return r.data as { hosts?: { host: string; ok: boolean; ms: number | null }[] } | undefined;
    },
  });
  return (
    <div>
      <Row>
        <Switch label={copy('ui.settings.network.offline')} help={copy('ui.settings.network.offline_help')} checked={n.work_offline} onChange={(v) => write.mutate({ network: { work_offline: v } })} />
      </Row>
      <Row>
        <TextField
          label={copy('ui.settings.network.proxy')}
          value={proxy}
          onChange={(e) => setProxy(e.target.value)}
          onBlur={() => write.mutate({ network: { proxy_url: proxy || null } })}
          mono
        />
      </Row>
      <Row>
        <TextField
          label={copy('ui.settings.network.no_proxy')}
          value={noProxy}
          onChange={(e) => setNoProxy(e.target.value)}
          onBlur={() => write.mutate({ network: { no_proxy: noProxy || null } })}
          mono
        />
      </Row>
      <Row>
        <h2 className="mb-2 text-sm font-[500] text-ink">{copy('ui.settings.network.mirrors')}</h2>
        <dl className="grid gap-1 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-ink-3">{copy('ui.settings.network.mirror_github')}</dt>
          <dd className="mono text-ink-2">{n.mirrors.github}</dd>
          <dt className="text-ink-3">{copy('ui.settings.network.mirror_pypi')}</dt>
          <dd className="mono text-ink-2">{n.mirrors.pypi}</dd>
          <dt className="text-ink-3">{copy('ui.settings.network.mirror_conda')}</dt>
          <dd className="mono text-ink-2">{n.mirrors.conda}</dd>
        </dl>
      </Row>
      <Row>
        <Button onClick={() => test.mutate()} loading={test.isPending} disabledReason={n.work_offline ? copy('ui.settings.network.offline_help') : undefined}>
          {copy('ui.settings.network.test')}
        </Button>
        {test.data ? (
          <ul className="mt-2 space-y-1 text-sm">
            {(test.data?.hosts ?? []).map((h) => (
              <li key={h.host} className="num">
                {copy('ui.settings.network.test_result', { host: h.host, result: h.ok ? copy('ui.status.ok') : copy('ui.status.failure'), ms: formatInteger(h.ms ?? 0) })}
              </li>
            ))}
          </ul>
        ) : null}
        {test.error ? <ErrorPanel className="mt-3" error={asAppError(test.error)} /> : null}
      </Row>
    </div>
  );
}

function Privacy({ doc }: { doc: SettingsDoc }) {
  const write = useSettingsWriter();
  const p = doc.privacy;
  return (
    <div>
      <Row>
        <p className="text-ink">{copy('ui.settings.privacy.intro')}</p>
        <p className="mt-1 text-sm text-ink-2">{copy('ui.settings.privacy.no_analytics')}</p>
      </Row>
      <Row>
        <Switch
          label={copy('ui.settings.privacy.pdb_fetch')}
          help={copy('ui.settings.privacy.sends', { what: copy('ui.settings.privacy.pdb_fetch_sends') })}
          checked={p.pdb_fetch}
          onChange={(v) => write.mutate({ privacy: { pdb_fetch: v } })}
        />
      </Row>
      <Row>
        <Switch
          label={copy('ui.settings.privacy.msa')}
          help={copy('ui.settings.privacy.sends', { what: copy('ui.settings.privacy.msa_sends') })}
          checked={p.msa_server}
          onChange={(v) => write.mutate({ privacy: { msa_server: v } })}
        />
        <p className="mt-1 text-xs text-ink-3">{copy('ui.settings.privacy.per_screen')}</p>
      </Row>
      <Row>
        <Switch
          label={copy('ui.settings.privacy.models')}
          help={copy('ui.settings.privacy.sends', { what: copy('ui.settings.privacy.models_sends') })}
          checked={p.model_downloads}
          onChange={(v) => write.mutate({ privacy: { model_downloads: v } })}
        />
      </Row>
      <Row>
        <h2 className="text-sm font-[500] text-ink">{copy('ui.settings.privacy.updates')}</h2>
        <p className="text-sm text-ink-2">
          {copy('ui.settings.privacy.sends', { what: copy('ui.settings.privacy.updates_sends') })} ({copy('ui.settings.privacy.manual')})
        </p>
      </Row>
      <Row>
        <h2 className="text-sm font-[500] text-ink">{copy('ui.settings.privacy.sends', { what: '' })}</h2>
        <ul className="space-y-1 text-sm text-ink-2">
          {p.sends.map((s) => (
            <li key={s.feature}>
              {s.feature}: {s.what}
            </li>
          ))}
        </ul>
      </Row>
    </div>
  );
}

function Policies() {
  return (
    <div>
      <Row>
        <p className="text-ink">{copy('ui.settings.policies.intro')}</p>
        <p className="mt-1 text-sm text-ink-2">{copy('ui.settings.policies.delete_note')}</p>
      </Row>
      <Row>
        <PoliciesEditor />
      </Row>
    </div>
  );
}

function Advanced({ doc }: { doc: SettingsDoc }) {
  const write = useSettingsWriter();
  const ui = useUiStore();
  const [quitOpen, setQuitOpen] = useState(false);
  const [lanToken, setLanToken] = useState<string | null>(null);
  const a = doc.advanced;
  const quit = useMutation({
    mutationFn: async () => {
      await api.DELETE('/api/session');
    },
  });
  return (
    <div>
      <Row>
        <Switch
          label={copy('ui.settings.advanced.expert')}
          help={copy('ui.settings.advanced.expert_help')}
          checked={a.expert_controls}
          onChange={(v) => {
            ui.setExpertControls(v);
            write.mutate({ advanced: { expert_controls: v } });
          }}
        />
      </Row>
      <Row>
        <Switch
          label={copy('ui.settings.advanced.lan')}
          help={copy('ui.settings.advanced.lan_warning')}
          checked={a.lan_access}
          onChange={(v) =>
            write.mutate(
              { advanced: { lan_access: v } },
              { onSuccess: (data) => setLanToken(v ? (data?.lan_token ?? null) : null) },
            )
          }
        />
        {lanToken ? (
          <div className="mt-2 space-y-1">
            <p className="text-sm text-ink-2">{copy('ui.settings.advanced.token_once')}</p>
            <CopyField what={copy('ui.settings.advanced.lan')} value={lanToken} />
          </div>
        ) : null}
      </Row>
      <Row>
        <NumberField label={copy('ui.settings.advanced.port')} value={a.port} onChange={(v) => (v === null ? undefined : write.mutate({ advanced: { port: v } }))} min={1024} max={65535} />
      </Row>
      <Row>
        <Switch
          label={copy('ui.settings.advanced.background')}
          help={copy('ui.settings.advanced.background_help')}
          checked={a.background_at_login}
          onChange={(v) => write.mutate({ advanced: { background_at_login: v } })}
        />
      </Row>
      <Row>
        <Select
          label={copy('ui.settings.advanced.log_detail')}
          value={a.log_level}
          onChange={(v) => write.mutate({ advanced: { log_level: v } })}
          options={[
            { value: 'info', label: copy('ui.settings.advanced.log_normal') },
            { value: 'debug', label: copy('ui.settings.advanced.log_verbose') },
          ]}
        />
      </Row>
      <Row>
        {/* There are no hints or tips to reset (1.5); the snoozed notices are reset through the notices centre, which
            needs a server endpoint this version does not have, so the control states that instead of pretending. */}
        <Button disabledReason={copy('ui.state.gated')}>{copy('ui.settings.advanced.reset_hints')}</Button>
      </Row>
      <Row>
        <Button variant="danger" onClick={() => setQuitOpen(true)}>
          {copy('ui.settings.advanced.quit')}
        </Button>
        <Dialog
          open={quitOpen}
          onOpenChange={setQuitOpen}
          title={copy('ui.settings.advanced.quit_question')}
          description={copy('ui.settings.advanced.quit_body')}
          actions={
            <>
              <Button onClick={() => setQuitOpen(false)}>{copy('ui.action.cancel')}</Button>
              <Button variant="danger" onClick={() => quit.mutate()} loading={quit.isPending}>
                {copy('ui.settings.advanced.quit_confirm')}
              </Button>
            </>
          }
        />
      </Row>
    </div>
  );
}

function About({ doc }: { doc: SettingsDoc }) {
  const system = useQuery(systemQuery());
  const updateCheck = useMutation({
    mutationFn: async () => {
      const r = await api.POST('/api/system/update-check');
      return r.data;
    },
  });
  return (
    <div>
      <Row>
        <h2 className="mb-2 text-sm font-[500] text-ink">{copy('ui.settings.about.versions')}</h2>
        <dl className="grid gap-1 text-sm sm:grid-cols-[12rem_1fr]">
          <dt className="text-ink-3">{copy('ui.settings.about.interface')}</dt>
          <dd className="mono text-ink-2">{__APP_VERSION__}</dd>
          <dt className="text-ink-3">{copy('ui.settings.about.server')}</dt>
          <dd className="mono text-ink-2">{doc.about.version || system.data?.version}</dd>
        </dl>
      </Row>
      <Row>
        <h2 className="mb-1 text-sm font-[500] text-ink">{copy('ui.settings.about.updates')}</h2>
        <p className="mb-3 text-sm text-ink-2">{copy('ui.settings.about.updates_help')}</p>
        <Button
          onClick={() => updateCheck.mutate()}
          loading={updateCheck.isPending}
          disabledReason={doc.network.work_offline ? copy('ui.settings.network.offline_help') : undefined}
        >
          {copy('ui.settings.about.check_updates')}
        </Button>
        {updateCheck.data ? (
          <div className="mt-3 space-y-2 text-sm text-ink" data-update-check-result="">
            {updateCheck.data.latest_version === null ? (
              <p>{copy('ui.settings.about.no_releases', { current: updateCheck.data.current_version })}</p>
            ) : updateCheck.data.update_available ? (
              <>
                <p className="font-[500]">
                  {copy('ui.settings.about.update_available', {
                    latest: updateCheck.data.latest_version,
                    current: updateCheck.data.current_version,
                  })}
                </p>
                <CopyField what={copy('ui.settings.about.upgrade_command')} value="ligandry update --yes" />
              </>
            ) : (
              <p>{copy('ui.settings.about.up_to_date', { version: updateCheck.data.current_version })}</p>
            )}
          </div>
        ) : null}
        {updateCheck.error ? <ErrorPanel className="mt-3" error={asAppError(updateCheck.error)} /> : null}
      </Row>
      <Row>
        <h2 className="mb-2 text-sm font-[500] text-ink">{copy('ui.settings.about.licences')}</h2>
        <p className="text-sm text-ink-2">{copy('ui.settings.about.licences_help')}</p>
        <p className="num mt-1 text-sm text-ink">{copy('ui.settings.about.packages', { count: licences.packages.length })}</p>
        <details className="mt-2">
          <summary className="cursor-pointer text-sm text-ink">{copy('ui.action.show_all')}</summary>
          <div role="region" tabIndex={0} aria-label={copy('ui.settings.about.licences')} className="panel-scroll mt-2 max-h-72">
            <ul className="mono space-y-0.5 text-xs text-ink-2">
              {licences.packages.map((p) => (
                <li key={`${p.name}@${p.version}`}>
                  {p.name} {p.version} {p.license}
                </li>
              ))}
            </ul>
          </div>
        </details>
      </Row>
      <Row>
        <h2 className="mb-2 text-sm font-[500] text-ink">{copy('ui.settings.about.citations')}</h2>
        <p className="text-sm text-ink-2">{copy('ui.settings.about.citations_help')}</p>
        <ul className="mt-2 space-y-1 text-sm text-ink-2">
          {(doc.about.citations as { id?: string; text?: string }[]).map((c, i) => (
            <li key={c.id ?? i}>{c.text}</li>
          ))}
        </ul>
      </Row>
    </div>
  );
}

export function SettingsPage() {
  const params = useParams({ strict: false }) as { section?: string };
  const section = (SECTIONS as readonly string[]).includes(params.section ?? '') ? (params.section as Section) : 'appearance';
  useBreadcrumb([{ label: copy('ui.settings.title') }, { label: SECTION_LABEL[section]() }]);
  const { data, error, isPending, refetch } = useQuery(settingsQuery());

  const body = () => {
    if (section === 'appearance') return <Appearance />;
    if (isPending) return <Skeleton lines={5} label={copy('ui.state.loading')} />;
    if (error || !data)
      return (
        <ErrorPanel
          error={asAppError(error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      );
    switch (section) {
      case 'computer':
        return <Computer doc={data} />;
      case 'storage':
        return <Storage doc={data} />;
      case 'network':
        return <Network doc={data} />;
      case 'privacy':
        return <Privacy doc={data} />;
      case 'policies':
        return <Policies />;
      case 'advanced':
        return <Advanced doc={data} />;
      case 'about':
        return <About doc={data} />;
    }
  };

  return (
    <div className="content-gutter mx-auto flex w-full max-w-[var(--layout-content-max)] flex-col gap-6 py-6 md:flex-row">
      <nav aria-label={copy('ui.settings.sections')} className="md:w-56 md:shrink-0">
        <h1 className="mb-3 text-xl font-[600] text-ink">{copy('ui.settings.title')}</h1>
        <ul className="flex flex-wrap gap-1 md:flex-col">
          {SECTIONS.map((s) => (
            <li key={s}>
              <Link
                to="/settings/$section"
                params={{ section: s }}
                aria-current={s === section ? 'page' : undefined}
                className={cn(
                  'flex h-9 items-center rounded-2 px-3 text-sm no-underline',
                  s === section ? 'bg-surface-2 font-[500] text-ink' : 'text-ink-2 hover:bg-hover hover:text-ink',
                )}
              >
                {SECTION_LABEL[s]()}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <section aria-label={SECTION_LABEL[section]()} className="min-w-0 flex-1 md:max-w-[var(--layout-wizard-column)]">
        <h2 className="mb-2 text-lg font-[600] text-ink">{SECTION_LABEL[section]()}</h2>
        {body()}
      </section>
    </div>
  );
}
