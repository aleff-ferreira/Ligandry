// SETTINGS (UX_SPEC 7.4): every setting is read from and written to `GET/PUT /api/settings`; nothing here is a
// scientific default. Appearance applies at once without a reload (AC-SETTINGS-01); enabling LAN access shows the
// token once with its warning (AC-SETTINGS-02); Privacy lists every feature that contacts a host and what it sends
// (AC-SETTINGS-03). A control whose backend is not in this version is disabled with its reason, never hidden (0.6).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import licences from '../../generated/licenses.json';
import { api, asAppError, keys, settingsQuery, systemQuery, unwrap, type SettingsDoc } from '../../shared/api';
import { formatBytes, formatInteger, useGlide } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { PoliciesEditor, useDefaults } from '../../shared/plan';
import { DEFAULT_APPEARANCE, useAppearanceWriter, useBreadcrumb, useUiStore, type Appearance as AppearanceRecord } from '../../shared/shell';
import {
  Button,
  Checkbox,
  CopyField,
  Dialog,
  ErrorPanel,
  SegmentedControl,
  Select,
  SettingRow,
  Skeleton,
  Slider,
  Switch,
  TermHelp,
  TextField,
  cn,
  useToast,
} from '../../shared/ui';

import { CheckedNumberSetting, SaveError, SavedTextField, SectionSummary, SettingMetaLine, useSettingRows } from './rows';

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

function Row({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('border-b border-line py-4 last:border-0', className)}>{children}</div>;
}

/**
 * Resets appearance leaves: the interface's copy takes the default at once, and the server's record is sent `null` for them (RFC 7396), so the stored value is dropped.
 * `onResult` hears the error of a write that failed, or `null` once one worked: the page already shows the default, so it must say that the record did not keep it.
 */
function useAppearanceReset(D: AppearanceRecord, onResult: (error: unknown) => void) {
  const ui = useUiStore();
  const queryClient = useQueryClient();
  return (leaves: (keyof AppearanceRecord)[]) => {
    ui.setAppearance(Object.fromEntries(leaves.map((k) => [k, D[k]])) as Partial<AppearanceRecord>);
    if (!ui.serverSynced) return;
    const patch = { appearance: Object.fromEntries(leaves.map((k) => [k, null])) };
    void api
      .PUT('/api/settings', { body: patch as never })
      .then((r) => {
        if (r.data) queryClient.setQueryData(keys.settings(), r.data);
        onResult(null);
      })
      .catch((error: unknown) => onResult(error));
  };
}

function Appearance() {
  const ui = useUiStore();
  // A change applies here at once and is then written; when the write fails the page says so, as the other settings pages do (SaveError).
  const [saveError, setSaveError] = useState<unknown>(null);
  const write = useAppearanceWriter(setSaveError);
  const a = ui.appearance;
  const serverDefaults = useDefaults();
  // The defaults are the server's (`GET /api/defaults`, appearance.*); the interface's own copy of them (shared/shell/store.ts) stands in only until they arrive (first paint).
  const D = useMemo<AppearanceRecord>(() => {
    const out: Record<string, unknown> = { ...DEFAULT_APPEARANCE };
    for (const k of Object.keys(DEFAULT_APPEARANCE)) {
      const sd = serverDefaults.setting(`appearance.${k}`);
      if (sd && sd.value !== null && sd.value !== undefined) out[k] = sd.value;
    }
    return out as unknown as AppearanceRecord;
  }, [serverDefaults.doc]);
  const reset = useAppearanceReset(D, setSaveError);
  // Every row shows its default, says when the value differs, and resets it: `Reset` sends `null` for the leaf, so the server's record drops it and the default applies again.
  const changedKeys = (Object.keys(D) as (keyof AppearanceRecord)[]).filter((k) => a[k] !== D[k]);
  const changedCount = changedKeys.length + (ui.showProvenance ? 1 : 0);
  const meta = <K extends keyof AppearanceRecord>(key: K, label: string, defaultText: string) => ({
    defaultText,
    changed: a[key] !== D[key],
    valueKey: a[key],
    onReset: () => reset([key]),
    resetLabel: copy('ui.setting.reset_named', { label }),
    resetTo: copy('ui.setting.reset_to', { value: defaultText }),
  });
  const on = copy('ui.settings.appearance.on');
  const off = copy('ui.settings.appearance.off');
  return (
    <div>
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-3 border-b border-line pb-3" data-appearance-summary={changedCount}>
        <p className="text-sm text-ink-2">{changedCount > 0 ? copy('ui.settings.appearance.differs', { count: changedCount }) : copy('ui.settings.appearance.all_default')}</p>
        {changedCount > 0 ? (
          <Button
            size="sm"
            onClick={() => {
              reset(changedKeys);
              ui.setShowProvenance(false);
            }}
          >
            {copy('ui.settings.appearance.reset_all')}
          </Button>
        ) : null}
      </div>
      <SaveError error={saveError} />
      <Row>
        <SettingRow id="theme" {...meta('theme', copy('ui.settings.appearance.theme'), D.theme === 'dark' ? copy('ui.settings.appearance.theme_dark') : D.theme === 'light' ? copy('ui.settings.appearance.theme_light') : copy('ui.settings.appearance.theme_auto'))}>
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
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="layout" {...meta('layout', copy('ui.settings.appearance.layout'), D.layout === 'workbench' ? copy('ui.settings.appearance.layout_workbench') : copy('ui.settings.appearance.layout_guided'))}>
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
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="home" {...meta('home', copy('ui.settings.appearance.home_shows'), copy('ui.settings.appearance.home_next'))}>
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
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="density" {...meta('density', copy('ui.settings.appearance.density'), D.density === 'compact' ? copy('ui.settings.appearance.density_compact') : copy('ui.settings.appearance.density_comfortable'))}>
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
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="motion" {...meta('motion', copy('ui.settings.appearance.motion'), D.motion === 'reduce' ? copy('ui.settings.appearance.motion_reduce') : copy('ui.settings.appearance.motion_auto'))}>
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
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="text_size" {...meta('text_size_pct', copy('ui.settings.appearance.text_size'), `${D.text_size_pct} %`)}>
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
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="patterns" {...meta('patterns', copy('ui.settings.appearance.patterns'), D.patterns ? on : off)}>
          <Switch label={copy('ui.settings.appearance.patterns')} help={copy('ui.settings.appearance.patterns_help')} checked={a.patterns} onChange={(v) => write({ patterns: v })} />
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="contrast" {...meta('more_contrast', copy('ui.settings.appearance.contrast'), D.more_contrast ? on : off)}>
          <Switch label={copy('ui.settings.appearance.contrast')} help={copy('ui.settings.appearance.contrast_help')} checked={a.more_contrast} onChange={(v) => write({ more_contrast: v })} />
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="shortcuts" {...meta('single_key_shortcuts', copy('ui.settings.appearance.shortcuts'), D.single_key_shortcuts ? on : off)}>
          <Switch
            label={copy('ui.settings.appearance.shortcuts')}
            help={copy('ui.settings.appearance.shortcuts_help')}
            checked={a.single_key_shortcuts}
            onChange={(v) => write({ single_key_shortcuts: v })}
          />
        </SettingRow>
      </Row>
      <Row>
        <SettingRow
          id="provenance"
          defaultText={off}
          changed={ui.showProvenance}
          valueKey={ui.showProvenance}
          onReset={() => ui.setShowProvenance(false)}
          resetLabel={copy('ui.setting.reset_named', { label: copy('ui.settings.appearance.provenance') })}
          resetTo={copy('ui.setting.reset_to', { value: off })}
        >
          <Switch
            label={copy('ui.settings.appearance.provenance')}
            help={copy('ui.settings.appearance.provenance_help')}
            checked={ui.showProvenance}
            onChange={ui.setShowProvenance}
          />
          <p className="mt-1 text-xs text-ink-3">{copy('ui.settings.local_only')}</p>
        </SettingRow>
      </Row>
    </div>
  );
}

/** The mirrors the Network page lists, with their labels (read when drawn, so the catalogue is loaded by then). */
const MIRRORS = [
  ['github', () => copy('ui.settings.network.mirror_github')],
  ['pypi', () => copy('ui.settings.network.mirror_pypi')],
  ['conda', () => copy('ui.settings.network.mirror_conda')],
] as const;

const LEAVES = {
  computer: ['computer.gpus_allowed', 'computer.cpu_thread_limit'],
  storage: ['storage.upload_roots'],
  network: ['network.work_offline', 'network.proxy_url', 'network.no_proxy', 'network.mirrors.github', 'network.mirrors.pypi', 'network.mirrors.conda'],
  privacy: ['privacy.pdb_fetch', 'privacy.compound_lookup', 'privacy.msa_server', 'privacy.model_downloads'],
  advanced: ['advanced.expert_controls', 'advanced.lan_access', 'advanced.port', 'advanced.background_at_login', 'advanced.log_level'],
} as const;

/** The top of a page: how many of its settings differ from the server's defaults and one button that resets them; the words say when the defaults are not here. */
function Summary({ rows, leaves }: { rows: ReturnType<typeof useSettingRows>; leaves: readonly string[] }) {
  const sum = rows.summary(leaves);
  return (
    <>
      <SectionSummary count={sum.changed.length} onReset={sum.reset} unavailable={rows.defaults.status === 'ready' ? null : rows.defaults.whyNot('settings', leaves[0] ?? '')} />
      <SaveError error={rows.write.error} />
    </>
  );
}

function Computer({ doc }: { doc: SettingsDoc }) {
  const queryClient = useQueryClient();
  const rows = useSettingRows(doc);
  const system = useQuery(systemQuery());
  const detected = doc.computer.detected;
  const threads = rows.defaults.setting('computer.cpu_thread_limit');
  return (
    <div>
      <Summary rows={rows} leaves={LEAVES.computer} />
      <Row>
        <SettingRow id="gpus" {...rows.meta('computer.gpus_allowed', copy('ui.settings.computer.gpus'), { defaultLabel: copy('ui.settings.computer.all_gpus') })}>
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
                      rows.write.mutate({ computer: { gpus_allowed: [...allowed] } });
                    }}
                    help={copy('ui.settings.computer.source', { source: gpu.source })}
                  />
                </li>
              ))}
            </ul>
          )}
          <Button className="mt-3" size="sm" loading={system.isFetching} onClick={() => void queryClient.invalidateQueries({ queryKey: keys.system() })}>
            {copy('ui.settings.computer.detect_again')}
          </Button>
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="threads" {...rows.meta('computer.cpu_thread_limit', copy('ui.settings.computer.threads'))}>
          <CheckedNumberSetting
            id="settings-threads"
            label={copy('ui.settings.computer.threads')}
            value={doc.computer.cpu_thread_limit}
            min={threads?.minimum ?? 1}
            max={detected.threads}
            step={threads?.step}
            disabledReason={rows.notApplied('computer.cpu_thread_limit')}
            onSave={(v) => rows.write.mutate({ computer: { cpu_thread_limit: v } })}
          />
          <p className="mt-1 text-xs text-ink-3">{copy('ui.settings.computer.source', { source: detected.source })}</p>
        </SettingRow>
      </Row>
    </div>
  );
}

function Storage({ doc }: { doc: SettingsDoc }) {
  const rows = useSettingRows(doc);
  return (
    <div>
      <Summary rows={rows} leaves={LEAVES.storage} />
      <Row>
        <h2 className="mb-2 inline-flex items-center gap-2 text-sm font-[500] text-ink">
          {copy('ui.settings.storage.install_folder')}
          <TermHelp term="install_folder" />
        </h2>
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
        <SettingRow id="upload_roots" {...rows.meta('storage.upload_roots', copy('ui.settings.storage.upload_folders'))}>
          <h2 className="mb-2 text-sm font-[500] text-ink">{copy('ui.settings.storage.upload_folders')}</h2>
          <ul className="mono space-y-1 text-sm text-ink-2">
            {doc.storage.upload_roots.map((root) => (
              <li key={root.id}>{root.path}</li>
            ))}
          </ul>
        </SettingRow>
      </Row>
    </div>
  );
}

function Network({ doc }: { doc: SettingsDoc }) {
  const rows = useSettingRows(doc);
  const n = doc.network;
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
      <Summary rows={rows} leaves={LEAVES.network} />
      <Row>
        <SettingRow id="offline" {...rows.meta('network.work_offline', copy('ui.settings.network.offline'))}>
          <Switch label={copy('ui.settings.network.offline')} help={copy('ui.settings.network.offline_help')} checked={n.work_offline} onChange={(v) => rows.write.mutate({ network: { work_offline: v } })} />
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="proxy" {...rows.meta('network.proxy_url', copy('ui.settings.network.proxy'))}>
          <SavedTextField key={n.proxy_url ?? ''} label={copy('ui.settings.network.proxy')} value={n.proxy_url ?? ''} onSave={(v) => rows.write.mutate({ network: { proxy_url: v || null } })} />
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="no_proxy" {...rows.meta('network.no_proxy', copy('ui.settings.network.no_proxy'))}>
          <SavedTextField key={n.no_proxy ?? ''} label={copy('ui.settings.network.no_proxy')} value={n.no_proxy ?? ''} onSave={(v) => rows.write.mutate({ network: { no_proxy: v || null } })} />
        </SettingRow>
      </Row>
      <Row>
        <h2 className="mb-2 text-sm font-[500] text-ink">{copy('ui.settings.network.mirrors')}</h2>
        {/* The page offers no way to set a mirror: it shows what is stored, as fields that cannot be edited, and a mirror that nothing reads says so beside its field (UX_SPEC 0.6). */}
        <div className="space-y-3">
          {MIRRORS.map(([m, label]) => (
            <TextField key={m} label={label()} value={n.mirrors[m] ?? ''} readOnly mono disabledReason={rows.notApplied(`network.mirrors.${m}`)} />
          ))}
        </div>
        {MIRRORS.map(([m, label]) => {
          const meta = rows.meta(`network.mirrors.${m}`, label());
          return n.mirrors[m] || meta.restore || meta.unavailableReason ? <SettingMetaLine key={m} meta={meta} /> : null;
        })}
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
  const rows = useSettingRows(doc);
  const p = doc.privacy;
  return (
    <div>
      <Summary rows={rows} leaves={LEAVES.privacy} />
      <Row>
        <p className="text-ink">{copy('ui.settings.privacy.intro')}</p>
        <p className="mt-1 text-sm text-ink-2">{copy('ui.settings.privacy.no_analytics')}</p>
      </Row>
      <Row>
        <SettingRow id="pdb_fetch" {...rows.meta('privacy.pdb_fetch', copy('ui.settings.privacy.pdb_fetch'))}>
          <Switch
            label={copy('ui.settings.privacy.pdb_fetch')}
            help={copy('ui.settings.privacy.sends', { what: copy('ui.settings.privacy.pdb_fetch_sends') })}
            checked={p.pdb_fetch}
            onChange={(v) => rows.write.mutate({ privacy: { pdb_fetch: v } })}
          />
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="compound_lookup" {...rows.meta('privacy.compound_lookup', copy('ui.settings.privacy.compound_lookup'))}>
          <Switch
            label={copy('ui.settings.privacy.compound_lookup')}
            help={copy('ui.settings.privacy.sends', { what: copy('ui.settings.privacy.compound_lookup_sends') })}
            // The switch is in the server's document but not in the generated types; a server that sends none keeps the lookup on, which is its default.
            checked={(p as typeof p & { compound_lookup?: boolean }).compound_lookup !== false}
            onChange={(v) => rows.write.mutate({ privacy: { compound_lookup: v } })}
          />
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="msa_server" {...rows.meta('privacy.msa_server', copy('ui.settings.privacy.msa'))}>
          <Switch
            label={copy('ui.settings.privacy.msa')}
            help={copy('ui.settings.privacy.sends', { what: copy('ui.settings.privacy.msa_sends') })}
            checked={p.msa_server}
            disabledReason={rows.notApplied('privacy.msa_server')}
            onChange={(v) => rows.write.mutate({ privacy: { msa_server: v } })}
          />
          <p className="mt-1 flex flex-wrap items-center gap-1 text-xs text-ink-3">
            {copy('ui.settings.privacy.per_screen')}
            <TermHelp term="msa" />
          </p>
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="model_downloads" {...rows.meta('privacy.model_downloads', copy('ui.settings.privacy.models'))}>
          <Switch
            label={copy('ui.settings.privacy.models')}
            help={copy('ui.settings.privacy.sends', { what: copy('ui.settings.privacy.models_sends') })}
            checked={p.model_downloads}
            disabledReason={rows.notApplied('privacy.model_downloads')}
            onChange={(v) => rows.write.mutate({ privacy: { model_downloads: v } })}
          />
        </SettingRow>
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
  const rows = useSettingRows(doc);
  const ui = useUiStore();
  const [quitOpen, setQuitOpen] = useState(false);
  const [lanToken, setLanToken] = useState<string | null>(null);
  const a = doc.advanced;
  const port = rows.defaults.setting('advanced.port');
  const quit = useMutation({
    mutationFn: async () => {
      await api.DELETE('/api/session');
    },
  });
  // Brings back every notice the person snoozed: the strip and the bell ask for their lists again, and the count of the status poll follows.
  const toast = useToast();
  const queryClient = useQueryClient();
  const resetNotices = useMutation({
    mutationFn: async () => unwrap(await api.DELETE('/api/home/attention/snoozes')),
    onSuccess: (r) => {
      toast(r.cleared > 0 ? copy('ui.settings.advanced.reset_notices_done', { count: r.cleared }) : copy('ui.settings.advanced.reset_notices_none'));
      void queryClient.invalidateQueries({ queryKey: keys.home() });
      void queryClient.invalidateQueries({ queryKey: keys.status() });
    },
  });
  // The interface keeps its own copy of the expert switch: a Reset (here, or `Reset these settings`) sets it too.
  const expertDefault = rows.defaults.setting('advanced.expert_controls');
  const expertMeta = rows.meta('advanced.expert_controls', copy('ui.settings.advanced.expert'), { afterReset: (def) => ui.setExpertControls(def === true) });
  const sum = rows.summary(LEAVES.advanced);
  return (
    <div>
      <SectionSummary
        count={sum.changed.length}
        onReset={() => {
          sum.reset();
          if (expertDefault) ui.setExpertControls(expertDefault.value === true);
        }}
        unavailable={rows.defaults.status === 'ready' ? null : rows.defaults.whyNot('settings', 'advanced.port')}
      />
      <SaveError error={rows.write.error} />
      <Row>
        <SettingRow id="expert" {...expertMeta}>
          <Switch
            label={copy('ui.settings.advanced.expert')}
            help={copy('ui.settings.advanced.expert_help')}
            checked={a.expert_controls}
            onChange={(v) => {
              ui.setExpertControls(v);
              rows.write.mutate({ advanced: { expert_controls: v } });
            }}
          />
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="lan" {...rows.meta('advanced.lan_access', copy('ui.settings.advanced.lan'), { afterReset: () => setLanToken(null) })}>
          <Switch
            label={copy('ui.settings.advanced.lan')}
            help={copy('ui.settings.advanced.lan_warning')}
            checked={a.lan_access}
            onChange={(v) =>
              rows.write.mutate(
                { advanced: { lan_access: v } },
                { onSuccess: (data) => setLanToken(v ? (data?.lan_token ?? null) : null) },
              )
            }
          />
          <p className="mt-1 text-xs text-ink-3">{copy('ui.settings.advanced.restart_note')}</p>
          {lanToken ? (
            <div className="mt-2 space-y-1">
              <p className="text-sm text-ink-2">{copy('ui.settings.advanced.token_once')}</p>
              <CopyField what={copy('ui.settings.advanced.lan')} value={lanToken} />
            </div>
          ) : null}
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="port" {...rows.meta('advanced.port', copy('ui.settings.advanced.port'))}>
          <CheckedNumberSetting id="settings-port" label={copy('ui.settings.advanced.port')} value={a.port} min={port?.minimum ?? null} max={port?.maximum ?? null} step={port?.step} onSave={(v) => rows.write.mutate({ advanced: { port: v } })} />
          <p className="mt-1 text-xs text-ink-3">{copy('ui.settings.advanced.restart_note')}</p>
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="background" {...rows.meta('advanced.background_at_login', copy('ui.settings.advanced.background'))}>
          <Switch
            label={copy('ui.settings.advanced.background')}
            help={copy('ui.settings.advanced.background_help')}
            checked={a.background_at_login}
            disabledReason={rows.notApplied('advanced.background_at_login')}
            onChange={(v) => rows.write.mutate({ advanced: { background_at_login: v } })}
          />
        </SettingRow>
      </Row>
      <Row>
        <SettingRow id="log_level" {...rows.meta('advanced.log_level', copy('ui.settings.advanced.log_detail'), { optionLabel: (v) => (v === 'debug' ? copy('ui.settings.advanced.log_verbose') : copy('ui.settings.advanced.log_normal')) })}>
          <Select
            label={copy('ui.settings.advanced.log_detail')}
            value={a.log_level}
            onChange={(v) => rows.write.mutate({ advanced: { log_level: v } })}
            options={[
              { value: 'info', label: copy('ui.settings.advanced.log_normal') },
              { value: 'debug', label: copy('ui.settings.advanced.log_verbose') },
            ]}
          />
        </SettingRow>
      </Row>
      <Row>
        {/* There are no hints or tips to reset (1.5): what comes back is the notices the person snoozed for 7 days (UX_SPEC 7.3, `DELETE /api/home/attention/snoozes`). */}
        <p className="mb-2 text-sm text-ink-2">{copy('ui.settings.advanced.reset_notices_help')}</p>
        <Button onClick={() => resetNotices.mutate()} loading={resetNotices.isPending}>
          {copy('ui.settings.advanced.reset_notices')}
        </Button>
        {resetNotices.error ? <ErrorPanel className="mt-3" error={asAppError(resetNotices.error)} alert /> : null}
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

  const here = useGlide('settings');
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
        <h1 className="mb-3 page-title">{copy('ui.settings.title')}</h1>
        <ul className="relative flex flex-wrap gap-1 md:flex-col" data-glide="">
          {SECTIONS.map((s) => (
            <li key={s}>
              <Link
                to="/settings/$section"
                params={{ section: s }}
                aria-current={s === section ? 'page' : undefined}
                className={cn(
                  'relative isolate flex h-9 items-center rounded-2 px-3 text-sm no-underline',
                  s === section ? 'font-[500] text-ink' : 'text-ink-2 hover:bg-hover hover:text-ink',
                )}
              >
                {s === section ? <span ref={here} data-here="" className="absolute inset-0 -z-10 rounded-2 bg-surface-2" aria-hidden="true" /> : null}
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
