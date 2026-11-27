// RECORD (UX_SPEC 6.7, route /screens/$id/record): sealed scientific record with hashes, inputs, commands, decisions
// and acknowledgements (AC-RECORD-02), policies, host fingerprint, editable notes, hash verification, and actions.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { api, asAppError, keys, recordQuery, runQuery, unwrap } from '../../shared/api';
import { formatCount, formatHash, formatRelative } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Banner, Button, CodeBlock, CopyField, EngineChip, ErrorPanel, Skeleton, Tag, TextArea, useCopy, useToast } from '../../shared/ui';
import { bibtexOf, methodsNeedsChoice } from './methods';

export function RecordPage() {
  const { id = 'run-finished' } = useParams({ strict: false }) as { id?: string };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const run = useQuery(runQuery(id));
  const record = useQuery(recordQuery(id));
  const [notesText, setNotesText] = useState('');
  const methodsCopy = useCopy();
  const bibtexCopy = useCopy();

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.record_page.title') },
  ]);

  useEffect(() => {
    const serverNotes = (record.data as { notes?: { text?: string } } | undefined)?.notes?.text;
    if (typeof serverNotes === 'string') setNotesText(serverNotes);
  }, [record.data]);

  const saveNotes = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.PATCH('/api/runs/{id}/record', {
          params: { path: { id } },
          body: { notes: { text: notesText, tags: [] } },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.record(id) });
      toast(copy('results.record.notes_saved'));
    },
  });

  const verifyHashes = useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/runs/{id}/record/verify', { params: { path: { id } }, body: {} })),
  });

  const duplicateRun = useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/runs/{id}/duplicate', { params: { path: { id } }, body: {} })),
    onSuccess: (res) => {
      toast(copy('results.record.duplicated'));
      const draftId = (res as { draft_id?: string } | undefined)?.draft_id;
      void navigate({ to: '/screens/new/review', search: draftId ? ({ draft: draftId } as never) : undefined });
    },
  });

  if (record.isPending) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">RECORD</span>
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      </div>
    );
  }

  if (record.error || !record.data) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6">
        <span className="sr-only">RECORD</span>
        <ErrorPanel
          error={asAppError(record.error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void record.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      </div>
    );
  }

  const data = record.data as typeof record.data & {
    label?: string | null;
    sentence_past?: string;
    versions?: Record<string, unknown>;
    observed?: {
      versions?: Record<string, unknown> & { tools?: Record<string, unknown> };
    } | null;
    host?: { arch?: string; gpus?: string[]; driver?: string | null; distro_version?: string | null };
    policies_applied?: Array<{ name?: string; decision?: string }>;
    inputs: typeof record.data.inputs & {
      target?: { name: string; sha256: string };
    };
  };
  const targetName = data.inputs.target?.name ?? data.inputs.receptor?.filename ?? '';
  const targetSha = data.inputs.target?.sha256 ?? data.inputs.receptor?.sha256 ?? '';
  const seedRows: Array<{ engine: string; value: number; source: string }> = Array.isArray(data.seeds)
    ? (data.seeds as Array<{ engine: string; value: number; source: string }>)
    : Object.entries(data.seeds ?? {}).map(([engine, list]) => ({
        engine,
        value: list[0] ?? 0,
        source: 'plan',
      }));
  const isStaleBoltzTorch = (key: string, val: string) =>
    key === 'boltz2' && val.trim().toLowerCase().startsWith('torch ');
  const versionMap = (() => {
    const out: Record<string, string> = {};
    for (const c of data.environment?.components ?? []) {
      if (typeof c.version === 'string' && c.version.trim() && !isStaleBoltzTorch(c.id, c.version)) {
        out[c.id] = c.version;
      }
    }
    for (const [k, v] of Object.entries(data.versions ?? {})) {
      if (typeof v === 'string' && v.trim() && !isStaleBoltzTorch(k, v)) out[k] = v;
    }
    const obsVersions = data.observed?.versions;
    if (obsVersions && typeof obsVersions === 'object') {
      const tools = obsVersions.tools;
      if (tools && typeof tools === 'object') {
        for (const [k, v] of Object.entries(tools)) {
          if (typeof v === 'string' && v.trim()) out[k] = v;
        }
      }
      for (const [k, v] of Object.entries(obsVersions)) {
        if (k === 'tools' || k === 'autogrid') continue;
        if (typeof v === 'string' && v.trim() && !isStaleBoltzTorch(k, v)) out[k] = v;
      }
    }
    return out;
  })();
  const ligandryComp = (data.environment?.components ?? []).find((c) => c.id === 'ligandry');
  const hostInfo = data.environment?.host ?? data.host;
  const commandLines = (data.commands ?? []).map((cmd) => cmd.argv.join(' '));
  const decisions = data.decisions ?? [];
  const acks = data.acks ?? [];
  const verifyResult = verifyHashes.data;
  const allVerified = Boolean(verifyResult && verifyResult.library.matches && verifyResult.receptor.matches);

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-record-page={id}>
      <span className="sr-only">RECORD</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h1 className="page-title">{copy('ui.record_page.title')}</h1>
          {data.label ? <Tag>{data.label}</Tag> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => verifyHashes.mutate()} loading={verifyHashes.isPending}>
            {copy('results.record.verify')}
          </Button>
          <Button size="sm" onClick={() => duplicateRun.mutate()} loading={duplicateRun.isPending}>
            {copy('results.record.duplicate')}
          </Button>
          <a href={`/api/runs/${encodeURIComponent(id)}/record`} download={`record-${id}.json`} className="no-underline">
            <Button size="sm">{copy('results.record.download_json')}</Button>
          </a>
          <Button size="sm" onClick={() => window.print()}>
            {copy('results.record.print')}
          </Button>
          <Link to="/screens/$id/receipts" params={{ id }} className="no-underline">
            <Button size="sm" variant="primary">
              {copy('ui.run.live.open_receipts')}
            </Button>
          </Link>
        </div>
      </div>

      {verifyResult ? (
        <Banner
          kind={allVerified ? 'ok' : 'heads_up'}
          title={allVerified ? copy('results.record.verified_ok') : copy('results.record.verified_diff')}
        />
      ) : null}
      {verifyHashes.error ? <ErrorPanel error={asAppError(verifyHashes.error)} /> : null}

      <section className="space-y-3 panel p-5">
        {data.sealed_at ? <p className="text-xs text-ink-3">{copy('ui.record_page.sealed_at', { when: formatRelative(data.sealed_at) })}</p> : null}
        <p className="text-ink">{data.sentence_past ?? data.sentence_plain}</p>
        <div className="space-y-2 pt-2">
          <h2 className="legend">{copy('ui.record_page.hash')}</h2>
          <CopyField what={copy('ui.record_page.hash')} value={data.record_hash ?? ''} />
        </div>
        <div className="space-y-2 pt-1">
          <h2 className="legend">{copy('ui.record_page.plan_hash')}</h2>
          <CopyField what={copy('ui.record_page.plan_hash')} value={data.plan?.plan_hash ?? data.plan_hash ?? ''} />
        </div>
      </section>

      <section className="space-y-2 panel p-5 text-sm">
        <h2 className="text-base font-[600] text-ink">{copy('ui.record_page.inputs')}</h2>
        <dl className="grid gap-2 sm:grid-cols-2">
          <div>
            <dt className="text-ink-3">{copy('ui.targets.title')}</dt>
            <dd className="font-[500] text-ink">
              {targetName} <span className="mono text-xs text-ink-3">{formatHash(targetSha)}</span>
            </dd>
          </div>
          <div>
            <dt className="text-ink-3">{copy('ui.molsets.title')}</dt>
            <dd className="font-[500] text-ink">
              {data.inputs.library.name} <span className="mono text-xs text-ink-3">{formatHash(data.inputs.library.sha256 ?? '')}</span>
            </dd>
          </div>
        </dl>
      </section>

      {commandLines.length > 0 ? (
        <section className="space-y-2 panel p-5 text-sm">
          <h2 className="text-base font-[600] text-ink">{copy('results.record.commands')}</h2>
          <CodeBlock lines={commandLines} prompt={false} />
        </section>
      ) : null}

      {data.methods ? (
        <section className="space-y-3 panel p-5 text-sm" data-record-methods>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-[600] text-ink">{copy('results.record.methods')}</h2>
            <Button size="sm" onClick={() => void methodsCopy.copyText(data.methods)}>
              {methodsCopy.copied ? copy('ui.action.copied') : copy('results.record.methods_copy')}
            </Button>
          </div>
          <p className="text-ink-2">{copy('results.record.methods_lead')}</p>
          {methodsNeedsChoice(data.methods) ? <Banner kind="heads_up" title={copy('results.record.methods_choice')} /> : null}
          <p className="whitespace-pre-wrap text-ink" data-methods-text>
            {data.methods}
          </p>
          {(data.citations ?? []).length > 0 ? (
            <div className="space-y-2 border-t border-line pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="legend">{copy('results.record.citations')}</h3>
                <Button size="sm" onClick={() => void bibtexCopy.copyText(bibtexOf(data.citations ?? []))}>
                  {bibtexCopy.copied ? copy('ui.action.copied') : copy('results.record.bibtex_copy')}
                </Button>
              </div>
              <ul className="space-y-1 text-ink-2">
                {(data.citations ?? []).map((c) => (
                  <li key={c.engine}>{c.text}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="space-y-2 panel p-5 text-sm">
        <h2 className="text-base font-[600] text-ink">{copy('results.record.decisions')}</h2>
        {decisions.length === 0 && acks.length === 0 ? (
          <p className="text-ink-2">{copy('results.record.no_decisions')}</p>
        ) : (
          <ul className="space-y-2">
            {decisions.map((d) => {
              const chosen = (d as { chosen?: string }).chosen ?? d.answered_by?.option;
              return (
                <li key={d.id} className="border-b border-line pb-2 last:border-0 last:pb-0">
                  <p className="font-[500] text-ink">{(d as { title?: string }).title ?? d.question}</p>
                  {chosen ? <p className="mono text-xs text-ink-2">{chosen}</p> : null}
                </li>
              );
            })}
            {acks.map((ack, idx) => (
              <li key={idx} className="border-b border-line pb-2 last:border-0 last:pb-0">
                <Tag tone="strong">{(ack as { kind?: string }).kind ?? ack.text_version}</Tag>
                <span className="ml-2 text-xs text-ink-2">
                  {(ack as { statement?: string }).statement ?? ack.reason ?? formatRelative(ack.at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {(data.policies ?? []).length > 0 ? (
        <section className="space-y-2 panel p-5 text-sm">
          <h2 className="text-base font-[600] text-ink">{copy('results.record.policies')}</h2>
          <ul className="space-y-1 text-ink-2">
            {(data.policies ?? []).map((p) => (
              <li key={p.decision_id}>
                <span className="font-[500] text-ink">{p.policy.name}</span> · <span className="mono text-xs">{p.policy.answer}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="space-y-2 panel p-5 text-sm">
        <h2 className="text-base font-[600] text-ink">{copy('ui.record_page.seeds')}</h2>
        <ul className="space-y-1">
          {seedRows.map((s) => (
            <li key={s.engine} className="flex items-center justify-between">
              <EngineChip engine={s.engine} full />
              <span className="mono text-ink-2">
                {formatCount(s.value)} ({s.source})
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2 panel p-5 text-sm">
        <h2 className="text-base font-[600] text-ink">{copy('ui.record_page.versions')}</h2>
        <dl className="grid grid-cols-2 gap-2">
          {Object.entries(versionMap).map(([k, v]) => (
            <div key={k} className="flex justify-between border-b border-line pb-1">
              <dt className="text-ink-3">{k}</dt>
              <dd className="mono text-ink-2">{v}</dd>
            </div>
          ))}
        </dl>
        {ligandryComp && (ligandryComp.source || ligandryComp.sha256) ? (
          <p className="pt-1 text-xs text-ink-3" data-record-provenance="">
            {copy('results.record.provenance_label')}: {[ligandryComp.source, ligandryComp.sha256 ? `sha256:${ligandryComp.sha256.slice(0, 12)}` : null].filter(Boolean).join(' · ')}
          </p>
        ) : null}
      </section>

      {hostInfo ? (
        <section className="space-y-2 panel p-5 text-sm">
          <h2 className="text-base font-[600] text-ink">{copy('ui.record_page.host')}</h2>
          <p className="mono text-xs text-ink-2">
            {[hostInfo.arch, hostInfo.distro_version, ...(hostInfo.gpus ?? []), hostInfo.driver ? `driver ${hostInfo.driver}` : null]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </section>
      ) : null}

      <section className="space-y-3 panel p-5 text-sm">
        <TextArea
          label={copy('results.record.notes')}
          placeholder={copy('results.record.notes_placeholder')}
          value={notesText}
          onChange={(e) => setNotesText(e.target.value)}
          rows={3}
        />
        <Button size="sm" onClick={() => saveNotes.mutate()} loading={saveNotes.isPending}>
          {copy('results.record.save_notes')}
        </Button>
        {saveNotes.error ? <ErrorPanel error={asAppError(saveNotes.error)} /> : null}
      </section>
    </div>
  );
}
