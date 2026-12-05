// Target report (UX_SPEC 4.1): plain-row breakdown of chains, NMR models, altlocs, waters (default Remove), listed
// crystallisation additives (default Remove), open Decisions per other non-protein hetero group (no default, AC-NEW.TARGET-01),
// protonation pH, histidines, gaps, disulfides, read-only protein-flexibility line (AC-NEW.TARGET-03), prepared protein
// artefact download, and 3D preview.
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { API_ORIGIN, fetchText, type ReceptorChoices } from '../../../shared/api';
import { formatCount, formatDecimal, formatHash } from '../../../shared/lib';
import { copy } from '../../../shared/messages';
import { NoticeRow, planField, restoreLabel, useReceptorEdits } from '../../../shared/plan';
import { Button, Checkbox, EvidenceChip, Select, SettingMeta, StatusPill, Tag, TermHelp } from '../../../shared/ui';
import { ViewerShell } from '../../../shared/viewer';
import { heteroCards } from './heteroCards';
import type { NormalizedReceptor } from './model';
import { AdditivesSetting, HydrogensDefault, PhSetting, WatersSetting } from './TargetSettings';

/** Notices of the receptor that the report already says in the row they belong to (gaps, models, waters, kept additives and cofactors): not repeated below. */
const SAID_IN_PLACE = new Set(['T-GAPS', 'T-NMR', 'T-WATER', 'T-ADDITIVES-KEPT', 'T-HETERO-KEEP-UNVERIFIED']);

export interface TargetReportProps {
  receptor: NormalizedReceptor;
  /** `afterRestore` runs after a Restore of this change has put the previous receptor choice back (a cofactor's answer is a Decision of the draft too). */
  onPatchChoices: (choices: ReceptorChoices, options?: { afterRestore?: () => void }) => void;
  onHeteroDecision?: (heteroKey: string, choice: 'keep' | 'remove', decisionId: string | null) => void;
  onPrepare: () => void;
  preparing: boolean;
}

/** A policy for atoms with alternate positions in words: the server holds `highest_occupancy` or the label of one position. */
function altlocWords(value: string): string {
  if (value === 'highest_occupancy') return copy('plan.target.report.altloc_occ');
  if (value === 'A') return copy('plan.target.report.altloc_a');
  if (value === 'B') return copy('plan.target.report.altloc_b');
  return copy('plan.target.report.altloc_other', { label: value });
}

/** The choices for the alternate positions: the server's default, then every position it found in the file (A and B when it names none), and the policy it holds now. */
function altlocOptions(receptor: NormalizedReceptor): { value: string; label: string }[] {
  const labels = receptor.altlocLabels.length > 0 ? receptor.altlocLabels : ['A', 'B'];
  const held = receptor.altlocChoice;
  const all = held === 'highest_occupancy' || labels.includes(held) ? labels : [...labels, held];
  return [{ value: 'highest_occupancy', label: altlocWords('highest_occupancy') }, ...all.map((label) => ({ value: label, label: altlocWords(label) }))];
}

export function TargetReport({ receptor, onPatchChoices, onHeteroDecision, onPrepare, preparing }: TargetReportProps) {
  const [viewMode, setViewMode] = useState<'original' | 'prepared'>('original');
  const edits = useReceptorEdits(receptor.id);
  const proteinChains = receptor.chains.filter((c) => c.kind === 'protein');
  const otherChains = receptor.chains.filter((c) => c.kind !== 'protein');
  const keptProteinCount = proteinChains.filter((c) => c.keep).length;
  const totalResidues = receptor.chains.reduce((sum, c) => sum + c.residues, 0);
  const allGaps = receptor.chains.flatMap((c) => c.gaps.map((g) => ({ chain: c.id, ...g })));
  const shownNotices = receptor.notices.filter((n) => (n.severity === 'heads_up' || n.severity === 'blocker') && !SAID_IN_PLACE.has(n.code));

  const structureQuery = useQuery({
    queryKey: ['receptor-structure', receptor.id, viewMode],
    queryFn: () => fetchText(`/api/receptors/${encodeURIComponent(receptor.id)}/structure?view=${viewMode}`),
    retry: false,
    staleTime: 60_000,
  });

  const toggleChain = (chainId: string, nextKeep: boolean) => {
    const keptIds = receptor.chains
      .filter((c) => (c.id === chainId ? nextKeep : c.keep))
      .map((c) => c.id);
    onPatchChoices({ chains: keptIds });
  };

  return (
    <section aria-label={copy('plan.target.report.title')} className="space-y-5 panel p-5" data-target-report={receptor.id}>
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-3">
        <div>
          <h2 className="text-lg font-[600] text-ink">{receptor.name}</h2>
          <p className="mono mt-0.5 text-xs text-ink-3">
            {copy('plan.target.report.identity', {
              filename: receptor.filename,
              hash: formatHash(receptor.sha256),
              atoms: formatCount(receptor.atoms),
              hydrogens: formatCount(receptor.hydrogens),
              chains: copy('ui.targets.chains', { count: receptor.chains.length }),
            })}
          </p>
        </div>
        <span className="num text-sm text-ink-2">
          {copy('plan.target.report.summary', {
            chains: copy('ui.targets.chains', { count: receptor.chains.length }),
            residues: copy('ui.targets.residues', { count: formatCount(totalResidues) }),
            atoms: copy('ui.targets.atoms', { count: formatCount(receptor.atoms) }),
          })}
        </span>
      </header>

      {receptor.format === 'pdbqt' ? (
        <div className="space-y-2 border-b border-line pb-4">
          <h3 className="text-sm font-[600] text-ink">{copy('plan.target.as_supplied.title')}</h3>
          <p className="text-sm text-ink-2">{copy('plan.target.as_supplied.help')}</p>
          <p className="text-sm text-ink-2">{copy('plan.target.as_supplied.contents', {
            waters: formatCount(receptor.waterCount),
            groups: receptor.otherHetero.concat(receptor.additives).map((g) => g.resname).join(', ') || copy('plan.target.as_supplied.none'),
          })}</p>
        </div>
      ) : (
        <>
      {/* Chains */}
      <div className="space-y-2 border-b border-line pb-4" {...planField('target', 'chains')}>
        <h3 className="text-sm font-[600] text-ink">{copy('plan.target.report.chains')}</h3>
        <p className="text-sm text-ink-2">{copy('plan.target.report.chains_keep_help')}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {proteinChains.map((c) => {
            const isLast = c.keep && keptProteinCount <= 1;
            return (
              <Checkbox
                key={c.id}
                label={copy('plan.target.report.chain_row', { id: c.id, kind: c.kind, residues: formatCount(c.residues) })}
                checked={c.keep}
                disabledReason={isLast ? copy('plan.target.report.chain_last_reason') : undefined}
                onChange={(on) => toggleChain(c.id, on)}
              />
            );
          })}
        </div>
        {otherChains.length > 0 ? (
          <div className="mt-2 space-y-1 pt-1">
            <p className="text-xs font-[500] text-ink-3">{copy('plan.target.report.nucleic')}</p>
            {otherChains.map((c) => (
              <Checkbox
                key={c.id}
                label={copy('plan.target.report.chain_row', { id: c.id, kind: c.kind, residues: formatCount(c.residues) })}
                checked={c.keep}
                onChange={(on) => toggleChain(c.id, on)}
              />
            ))}
          </div>
        ) : null}
      </div>

      {/* NMR models when > 1 */}
      {receptor.models > 1 ? (
        <div className="border-b border-line pb-4" {...planField('target', 'model')}>
          <Select
            label={copy('plan.target.report.models')}
            help={copy('plan.target.report.models_help', { count: formatCount(receptor.models), chosen: formatCount(receptor.modelChosen) })}
            value={String(receptor.modelChosen)}
            options={Array.from({ length: receptor.models }, (_, i) => ({ value: String(i + 1), label: `Model ${i + 1}` }))}
            onChange={(v) => onPatchChoices({ model: Number(v) })}
          />
        </div>
      ) : null}

      {/* Alternate positions: the server lists the positions that are in the file; the choice is the policy it holds. */}
      <div className="border-b border-line pb-4" {...planField('target', 'altloc')}>
        {receptor.altlocCount > 0 ? (
          <Select
            label={copy('plan.target.report.altlocs')}
            help={copy('plan.target.report.altlocs_some', { count: receptor.altlocCount, n: formatCount(receptor.altlocCount), choice: altlocWords(receptor.altlocChoice) })}
            value={receptor.altlocChoice}
            options={altlocOptions(receptor)}
            onChange={(v) => onPatchChoices({ altloc: v as ReceptorChoices['altloc'] })}
          />
        ) : (
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span className="font-[600] text-ink">{copy('plan.target.report.altlocs')}</span>
            <span className="text-ink-2">{copy('plan.target.report.altlocs_none')}</span>
          </div>
        )}
      </div>

      {/* Hydrogens and Protonation pH */}
      <div className="space-y-3 border-b border-line pb-4" {...planField('target', 'ph')}>
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <span className="inline-flex items-center gap-2 font-[600] text-ink">
            {copy('plan.target.report.hydrogens')}
            <TermHelp term="hydrogens" />
          </span>
          <span className="text-ink-2">
            {receptor.hydrogensState === 'present'
              ? copy('plan.target.report.h_present', { count: formatCount(receptor.hydrogens) })
              : receptor.hydrogensState === 'partial'
                ? copy('plan.target.report.h_partial', { count: formatCount(receptor.hydrogens), ph: receptor.ph === null ? '' : formatDecimal(receptor.ph, 1) })
                : copy('plan.target.report.h_absent', { ph: receptor.ph === null ? '' : formatDecimal(receptor.ph, 1) })}
          </span>
        </div>
        <HydrogensDefault />
        {receptor.phUsed ? <PhSetting receptor={receptor} onPatchChoices={onPatchChoices} /> : <p className="text-sm text-ink-2">{copy('plan.target.report.ph_unused')}</p>}
      </div>

      {/* Waters (the server's default, AC-NEW.TARGET-02) */}
      <div className="space-y-2 border-b border-line pb-4" {...planField('target', 'waters')} data-target-waters="">
        <h3 className="text-sm font-[600] text-ink">{copy('plan.target.report.waters')}</h3>
        {receptor.waterCount === 0 ? <p className="text-sm text-ink-2">{copy('plan.target.report.waters_none')}</p> : <WatersSetting receptor={receptor} onPatchChoices={onPatchChoices} />}
      </div>

      {/* Crystallisation additives (the server's default, names listed, AC-NEW.TARGET-02) */}
      <div className="space-y-2 border-b border-line pb-4" {...planField('target', 'additives')} data-target-additives="">
        <h3 className="text-sm font-[600] text-ink">{copy('plan.target.report.additives')}</h3>
        {receptor.additives.length === 0 ? (
          <p className="text-sm text-ink-2">{copy('plan.target.report.additives_none')}</p>
        ) : (
          <>
            <p className="text-sm text-ink-2">
              {copy('plan.target.report.additives_summary', {
                list: receptor.additives
                  .map((a) => `${a.roleLabel ? `${a.roleLabel} (${a.resname})` : a.resname} ×${formatCount(a.count)}`)
                  .join(', '),
              })}
            </p>
            <AdditivesSetting receptor={receptor} onPatchChoices={onPatchChoices} />
          </>
        )}
      </div>

      {/* Other non-protein hetero groups: NO default, explicit Keep or Remove per group (AC-NEW.TARGET-01) */}
      <div className="space-y-3 border-b border-line pb-4" {...planField('target', 'hetero')} data-target-hetero="">
        <h3 className="text-sm font-[600] text-ink">{copy('plan.target.report.hetero')}</h3>
        {receptor.otherHetero.length === 0 ? (
          <p className="text-sm text-ink-2">{copy('plan.target.report.hetero_none')}</p>
        ) : (
          <ul className="space-y-3">
            {heteroCards(receptor.otherHetero).map((card) => {
              const h = card.item;
              const previous = card.choice;
              const choose = (choice: 'keep' | 'remove') => {
                onPatchChoices({ hetero: { [card.key]: choice } }, { afterRestore: () => (previous ? onHeteroDecision?.(card.key, previous, card.decisionId) : undefined) });
                onHeteroDecision?.(card.key, choice, card.decisionId);
              };
              return (
                <li key={card.key} className="space-y-2 rounded-2 border border-line-2 bg-surface-2 p-3" data-hetero-group={h.resname}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="mono font-[600] text-ink">
                        {card.chains.length === 0
                          ? `${h.resname} ×${formatCount(card.count)}`
                          : card.chains.length === 1
                            ? copy('plan.target.report.hetero_chain', { resname: h.resname, chain: card.chains[0], count: formatCount(card.count) })
                            : copy('plan.target.report.hetero_chains', { resname: h.resname, chains: card.chains.join(', '), count: formatCount(card.count) })}
                      </span>
                      {h.roleLabel ? <Tag>{h.roleLabel}</Tag> : null}
                      {h.roleGuess ? <Tag>{copy('plan.target.report.hetero_guess')}</Tag> : null}
                      {!receptor.prepared?.keptHeteroVerified ? <EvidenceChip evidence="unverified" showAll /> : null}
                    </div>
                    {card.choice === null ? (
                      <StatusPill kind="decision" word={copy('plan.target.report.hetero_unanswered')} />
                    ) : (
                      <StatusPill kind="done" word={card.choice === 'keep' ? copy('plan.target.report.hetero_keep') : copy('plan.target.report.hetero_remove')} />
                    )}
                  </div>
                  <p className="text-xs text-ink-2">{h.perEngineText ?? copy('plan.decision.hetero_group.per_engine')}</p>
                  {!receptor.prepared?.keptHeteroVerified ? (
                    <p className="text-xs text-ink-3">{copy('plan.decision.hetero_group.chip')}</p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant={card.choice === 'keep' ? 'primary' : 'secondary'}
                      pressed={card.choice === 'keep'}
                      onClick={() => choose('keep')}
                      data-hetero-action={`${h.resname}:keep`}
                    >
                      {copy('plan.target.report.hetero_keep')}
                    </Button>
                    <Button
                      size="sm"
                      variant={card.choice === 'remove' ? 'primary' : 'secondary'}
                      pressed={card.choice === 'remove'}
                      onClick={() => choose('remove')}
                      data-hetero-action={`${h.resname}:remove`}
                    >
                      {copy('plan.target.report.hetero_remove')}
                    </Button>
                  </div>
                  {(() => {
                    const last = edits.find((e) => e.key === `hetero:${card.key}`);
                    return last ? <SettingMeta changed={false} restore={{ label: restoreLabel(last.from), onClick: last.restore }} /> : null;
                  })()}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Non-standard residues */}
      {receptor.nonstandard.length > 0 ? (
        <div className="space-y-2 border-b border-line pb-4" {...planField('target', 'nonstandard')}>
          <h3 className="text-sm font-[600] text-ink">{copy('plan.target.report.nonstandard')}</h3>
          <ul className="space-y-2">
            {receptor.nonstandard.map((ns) => (
              <li key={ns.resname} className="flex flex-wrap items-center justify-between gap-2 rounded-2 border border-line p-2 text-sm">
                <span className="mono font-[500] text-ink">
                  {ns.resname} ×{formatCount(ns.count)}
                </span>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant={ns.choice === 'map' ? 'primary' : 'secondary'}
                    pressed={ns.choice === 'map'}
                    onClick={() => onPatchChoices({ nonstandard: { [ns.resname]: 'map' } })}
                  >
                    {copy('plan.target.report.nonstandard_map', { target: ns.mapping ?? 'standard' })}
                  </Button>
                  <Button
                    size="sm"
                    variant={ns.choice === 'remove' ? 'primary' : 'secondary'}
                    pressed={ns.choice === 'remove'}
                    onClick={() => onPatchChoices({ nonstandard: { [ns.resname]: 'remove' } })}
                  >
                    {copy('plan.target.report.nonstandard_remove')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Histidines */}
      {receptor.histidines.length > 0 ? (
        <div className="space-y-2 border-b border-line pb-4" {...planField('target', 'histidines')}>
          <h3 className="text-sm font-[600] text-ink">{copy('plan.target.report.histidines')}</h3>
          <p className="text-sm text-ink-2">{copy('plan.target.report.histidines_help')}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {receptor.histidines.map((h) => {
              const tag = h.propka
                ? copy('plan.target.report.histidine_propka', { state: h.propka })
                : h.fromFile
                  ? copy('plan.target.report.histidine_file', { state: h.fromFile })
                  : undefined;
              return (
                <Select
                  key={h.id}
                  label={h.id}
                  help={tag}
                  value={h.choice ?? h.fromFile ?? h.propka ?? 'auto'}
                  options={[
                    { value: 'auto', label: copy('plan.target.report.histidine_auto') },
                    { value: 'HID', label: 'HID (delta-protonated)' },
                    { value: 'HIE', label: 'HIE (epsilon-protonated)' },
                    { value: 'HIP', label: 'HIP (doubly protonated, +1)' },
                  ]}
                  onChange={(v) => onPatchChoices({ histidines: { [h.id]: v === 'auto' ? null : (v as 'HID' | 'HIE' | 'HIP') } })}
                />
              );
            })}
          </div>
        </div>
      ) : null}

        </>
      )}

      {/* Gaps & Disulfides */}
      <div className="grid gap-4 border-b border-line pb-4 text-sm sm:grid-cols-2">
        <div>
          <h3 className="font-[600] text-ink">{copy('plan.target.report.gaps')}</h3>
          {allGaps.length === 0 ? (
            <p className="text-ink-2">{copy('plan.target.report.gaps_none')}</p>
          ) : (
            <ul className="mt-1 space-y-0.5 text-ink-2">
              {allGaps.map((g, i) => (
                <li key={`${g.chain}-${i}`}>
                  {copy('plan.target.report.gap_line', {
                    chain: g.chain,
                    count: g.missing,
                    n: formatCount(g.missing),
                    after: String(g.after),
                    before: String(g.before),
                  })}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="font-[600] text-ink">{copy('plan.target.report.disulfides')}</h3>
          <p className="text-ink-2">{copy('plan.target.report.disulfides_count', { count: receptor.disulfideCount })}</p>
        </div>
      </div>

      {/* Read-only protein flexibility line (AC-NEW.TARGET-03) */}
      <div className="space-y-1 border-b border-line pb-4 text-sm" data-protein-flexibility="">
        <h3 className="font-[600] text-ink">{copy('plan.target.report.flexibility')}</h3>
        <p className="text-ink-2">{receptor.flexibilityText ?? copy('plan.target.report.flexibility_rigid')}</p>
      </div>

      {/* Prepared protein summary & download */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
        <div className="space-y-1 text-sm">
          <h3 className="font-[600] text-ink">{copy('plan.target.report.prepared_title')}</h3>
          {receptor.prepared?.ready ? (
            <p className="text-ink-2">
              {receptor.prepared.actions.length > 0
                ? copy('plan.target.report.prepared_summary', {
                    actions: receptor.prepared.actions.join('; '),
                    hash: formatHash(receptor.prepared.sha256 ?? receptor.sha256),
                  })
                : copy('plan.target.report.prepared_ready', { hash: formatHash(receptor.prepared.sha256 ?? receptor.sha256) })}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={onPrepare} loading={preparing} disabledReason={preparing ? copy('plan.target.report.preparing') : undefined}>
            {copy('plan.target.report.prepare')}
          </Button>
          {receptor.prepared?.ready ? (
            <a
              href={`${API_ORIGIN}/api/receptors/${encodeURIComponent(receptor.id)}/structure?view=prepared&download=1`}
              className="text-sm text-ink underline underline-offset-2"
            >
              {copy('ui.targets.download')}
            </a>
          ) : null}
        </div>
      </div>

      {/* What the server noticed that no row above says: the preparation kept a histidine off a metal, a chosen form puts a hydrogen on the
          nitrogen a metal binds (T-HIS-METAL-*), and the like. Heads-ups and blockers only; the rows above carry the rest. */}
      {shownNotices.length > 0 ? (
        <div className="space-y-2 border-b border-line pb-4" data-target-notices="">
          <h3 className="text-sm font-[600] text-ink">{copy('plan.target.report.notices')}</h3>
          <ul className="space-y-2">
            {shownNotices.map((n) => (
              <NoticeRow key={n.id} notice={n} />
            ))}
          </ul>
        </div>
      ) : null}

      {/* 3D preview */}
      <div className="space-y-2">
        <h3 className="text-sm font-[600] text-ink">{copy('plan.target.report.look')}</h3>
        <ViewerShell
          structureText={structureQuery.data ?? null}
          loading={structureQuery.isPending}
          viewValue={viewMode}
          onViewChange={(v) => setViewMode(v as 'original' | 'prepared')}
          viewOptions={[
            { value: 'original', label: copy('ui.viewer.view_original') },
            {
              value: 'prepared',
              label: copy('ui.viewer.view_prepared'),
              disabledReason: receptor.prepared?.ready ? undefined : copy('plan.target.report.prepare'),
            },
          ]}
        />
      </div>
    </section>
  );
}
