// Data and guidance (UX_SPEC 8.12, 8.13): Figure in all eight states, EngineChip, EvidenceChip, ProvenanceChip,
// ProvenancePopover, Term, Tag and the rigid-body stamp. A Figure always names its provenance basis (lint
// figure-requires-provenance) and no state renders empty text (HT01). An engine is named only by its chip (8.3).
import fixtures from '../fixtures.json';
import { copy } from '../../src/shared/messages';
import { EngineChip, EvidenceChip, Figure, ProvenanceChip, ProvenancePopover, RigidStamp, Tag, Term } from '../../src/shared/ui';
import type { GalleryEntry } from '../registry';

const basis = fixtures.basis;
const limit = fixtures.over_limit;

export const data: GalleryEntry[] = [
  {
    id: 'Figure',
    group: 'Data',
    owner: 'W2',
    notes: 'The unit of every number: eight states, each with its own text, each opening a provenance popover (L3, L6).',
    states: [
      { name: 'value', node: <Figure figure={{ state: 'value', value: fixtures.score_kcal_mol, unit: 'kcal/mol' }} kind="energy" basis={basis} /> },
      { name: 'zero', node: <Figure figure={{ state: 'zero', value: 0, unit: 'kcal/mol', reason: copy('results.reason.rigid_body') }} kind="energy" basis="audit:torsional_term" /> },
      { name: 'estimated', node: <Figure figure={{ state: 'estimated', value: fixtures.estimate_seconds, evidence: 'estimate' }} kind="duration" basis="plan:estimate" /> },
      { name: 'missing', node: <Figure figure={{ state: 'missing', reason: copy('results.reason.engine_did_not_report') }} basis="engine:gnina" /> },
      { name: 'not-applicable', node: <Figure figure={{ state: 'not_applicable', reason: copy('results.reason.no_box', { engine: 'Boltz-2' }) }} basis="plan:engines" /> },
      { name: 'nonfinite', node: <Figure figure={{ state: 'nonfinite', raw: 'nan' }} basis={basis} /> },
      { name: 'pending', node: <Figure figure={{ state: 'pending', reason: 'GNINA' }} basis="run:queue" pendingWhat="GNINA" /> },
      { name: 'failed', node: <Figure figure={{ state: 'failed', reason: copy('results.reason.over_limit', { n: limit.free_bonds, limit: limit.limit }), code: 'ADG-REFUSED' }} basis="engine:autodock-gpu:log" /> },
      {
        name: 'invalid',
        node: (
          <Figure
            figure={{ state: 'value', value: fixtures.score_invalid_kcal_mol, unit: 'kcal/mol' }}
            kind="energy"
            basis={basis}
            invalid="ENGINE_DISAGREES"
          />
        ),
      },
      {
        name: 'with-uncertainty',
        node: <Figure figure={{ state: 'value', value: fixtures.score_kcal_mol, unit: 'kcal/mol', uncertainty: fixtures.score_uncertainty, evidence: 'measured_here' }} kind="energy" basis={basis} showAllEvidence />
      },
    ],
  },
  {
    id: 'EngineChip',
    group: 'Data',
    owner: 'W2',
    notes: 'The only way to name an engine: a monogram chip with a 3 px accent bar; never a state light, never colour alone.',
    states: [
      { name: 'autodock-gpu', node: <EngineChip engine="autodock-gpu" /> },
      { name: 'gnina-full', node: <EngineChip engine="gnina" full /> },
      { name: 'vina-gpu-not-verified', node: <EngineChip engine="vina-gpu" full verified={false} /> },
      { name: 'boltz2', node: <EngineChip engine="boltz2" full verified={false} /> },
      { name: 'dynamicbind', node: <EngineChip engine="dynamicbind" full verified={false} /> },
      {
        name: 'all-five',
        node: (
          <span className="flex flex-wrap items-center gap-2">
            <EngineChip engine="autodock-gpu" />
            <EngineChip engine="gnina" />
            <EngineChip engine="vina-gpu" />
            <EngineChip engine="boltz2" />
            <EngineChip engine="dynamicbind" />
          </span>
        ),
      },
    ],
  },
  {
    id: 'EvidenceChip',
    group: 'Guidance',
    owner: 'W2',
    notes: 'Estimate and Not verified are always visible; the rest appear with "Show provenance everywhere" (2.8).',
    states: [
      { name: 'estimate', node: <EvidenceChip evidence="estimate" /> },
      { name: 'not-verified', node: <EvidenceChip evidence="unverified" /> },
      { name: 'measured-here', node: <EvidenceChip evidence="measured_here" showAll /> },
      { name: 'from-your-runs', node: <EvidenceChip evidence="your_history" showAll /> },
      { name: 'engine-docs', node: <EvidenceChip evidence="engine_docs" showAll /> },
      { name: 'stale', node: <EvidenceChip evidence="measured_here" showAll stale /> },
    ],
  },
  {
    id: 'ProvenanceChip',
    group: 'Guidance',
    owner: 'W2',
    notes: 'Seven data kinds; in Guided only a changed, derived, detected, managed or policy value shows one (MD20).',
    states: [
      { name: 'default-hidden', node: <ProvenanceChip kind="default" /> },
      { name: 'default-shown', node: <ProvenanceChip kind="default" showAll /> },
      { name: 'changed-by-you', node: <ProvenanceChip kind="chosen" onReset={() => undefined} /> },
      { name: 'preset', node: <ProvenanceChip kind="preset" showAll /> },
      { name: 'derived', node: <ProvenanceChip kind="derived" /> },
      { name: 'detected', node: <ProvenanceChip kind="detected" /> },
      { name: 'managed', node: <ProvenanceChip kind="managed" /> },
      { name: 'policy', node: <ProvenanceChip kind="policy" /> },
      { name: 'word-hidden-in-dense-table', node: <ProvenanceChip kind="detected" wordHidden /> },
    ],
  },
  {
    id: 'ProvenancePopover',
    group: 'Guidance',
    owner: 'W2',
    notes: 'The five parts of 6.4 for a value that is not a Figure (a seed, a hash, a choice); keyboard reachable.',
    states: [
      {
        name: 'seed',
        node: (
          <ProvenancePopover
            trigger={
              <button type="button" className="mono rounded-1 border border-line-2 px-2 py-1 text-sm">
                {fixtures.seed}
              </button>
            }
            basis="plan:seed"
            parts={{
              what: copy('ui.glossary.seed.definition'),
              how: copy('ui.seed.chosen', { seed: fixtures.seed }),
              source: 'plan:seed',
            }}
          />
        ),
      },
    ],
  },
  {
    id: 'Term',
    group: 'Guidance',
    owner: 'W2',
    notes: 'A dotted-underline term whose hovercard holds the one-sentence definition of A.5; opens on focus too.',
    states: [
      { name: 'free-bond', node: <Term term="free_bond" /> },
      { name: 'with-on-your-data', node: <Term term="rigid_body" onYourData={copy('ui.molsets.no_controls')} /> },
    ],
  },
  {
    id: 'Tag',
    group: 'Data',
    owner: 'W2',
    notes: 'A small neutral tag: Draft, Example, a count, a code.',
    states: [
      { name: 'neutral', node: <Tag>{copy('ui.screens.draft')}</Tag> },
      { name: 'strong', node: <Tag tone="strong">{copy('ui.breadcrumb.state.example')}</Tag> },
      { name: 'code', node: <Tag><span className="mono">S47</span></Tag> },
    ],
  },
  {
    id: 'RigidStamp',
    group: 'Data',
    owner: 'W2',
    notes: 'The bordered RIGID BODY (your choice) stamp: text and icon, never colour alone; it appears on every page of that screen (U10).',
    states: [{ name: 'default', node: <RigidStamp /> }],
  },
];
