// The plan module (UX_SPEC 2.8, 4.4, 10.7, owner W6): the Sentence, the Decision card and inbox, the notice row, the price tag, the
// why-not line, the Policy card, the folds and the schema-driven form, each in every state that changes how it looks or reads.
// The frame of the journey and the engine cards need the router and the API; they are covered by the page tests (e2e/specs/plan).
import { SchemaForm, ManagedList, normalizeSchema } from '../../src/shared/form';
import { copy } from '../../src/shared/messages';
import { DecisionCard, DecisionInbox, Disclosure, NoticeRow, Policy, PriceTag, QuantityFigure, Sentence, WhyNot, planFixtures as f } from '../../src/shared/plan';
import { AdvancedPanel, Button, ErrorSummary, NumberField, PreviewStrip, SegmentedControl, SettingMeta, SettingRow } from '../../src/shared/ui';
import type { GalleryEntry } from '../registry';

const noop = () => undefined;
const schema = normalizeSchema(f.engineSchema('autodock-gpu'));
const values = { nrun: 50, heuristics: true, lsmet: 'ad', nev: 2500000 };
const recommended = f.overLimitDecision({ options: f.overLimitDecision().options.map((o, i) => ({ ...o, recommended: i === 0 })) });
const needsAck = f.overLimitDecision({ id: 'dec-ack', question: 'supplied-rigid came as a PDBQT with no free bonds. What should happen?', options: [
  { id: 'again', label: 'Prepare it again from its structure', consequence: 'Ligandry writes the file and audits every bond.', recommended: true, patch: [], needs_ack: false, policy_answerable: true },
  { id: 'as_supplied', label: 'Dock it as supplied', consequence: 'It is docked as one fixed piece and every result row carries the stamp.', recommended: false, patch: [], needs_ack: true, policy_answerable: false },
] });
const answered = f.overLimitDecision({ id: 'dec-answered', answered_by: { option: 'skip_ad', at: '2026-10-13T12:04:00.000Z', policy: null, reason: null } });
const byPolicy = f.overLimitDecision({ id: 'dec-policy', answered_by: { option: 'skip_ad', at: '2026-10-13T12:04:00.000Z', policy: 'Triage', reason: null } });
const many = Array.from({ length: 5 }, (_, i) => f.overLimitDecision({ id: `dec-${i}`, question: `Decision number ${i + 1}: what should happen to its molecules?` }));
const fix = { id: 'budget', label: 'Switch the automatic budget off and set 2,500,000 evaluations', kind: 'apply' as const, patch: [] };

export const plan: GalleryEntry[] = [
  {
    id: 'Sentence',
    group: 'Guidance',
    owner: 'W6',
    notes: 'The server-written clauses; slots are links whose underline carries the status (dotted default, solid chosen, wavy with a triangle a Decision) and whose description says it in words.',
    states: [
      { name: 'default', node: <Sentence tokens={f.sentenceTokens()} /> },
      {
        name: 'decision-open',
        node: (
          <Sentence
            tokens={[
              { text: 'Docking ', status: null, ref: null },
              { text: '3 molecules', status: 'decision', ref: { step: 'flexibility', field: 'over_limit' } },
              { text: ' over the limit of AutoDock-GPU.', status: null, ref: null },
            ]}
          />
        ),
      },
      { name: 'updating-engines', node: <Sentence tokens={f.sentenceTokens()} updating={['engines']} /> },
      { name: 'two-lines', node: <Sentence tokens={f.sentenceTokens()} lines={2} className="max-w-md" /> },
    ],
  },
  {
    id: 'DecisionCard',
    group: 'Guidance',
    owner: 'W6',
    notes: 'A fieldset whose legend is the question; no risky option is ever preselected; one button names the consequence; Esc never dismisses a Decision.',
    states: [
      { name: 'open', node: <DecisionCard decision={f.overLimitDecision()} onAnswer={noop} engineName={f.engineNameOf} policiesHref="/settings/policies" /> },
      { name: 'recommended', node: <DecisionCard decision={recommended} onAnswer={noop} engineName={f.engineNameOf} /> },
      { name: 'needs-acknowledgement', node: <DecisionCard decision={needsAck} onAnswer={noop} onAcknowledge={noop} /> },
      { name: 'answered-by-you', node: <DecisionCard decision={answered} onAnswer={noop} /> },
      { name: 'answered-by-policy', node: <DecisionCard decision={byPolicy} onAnswer={noop} /> },
      { name: 'saving', node: <DecisionCard decision={f.overLimitDecision()} onAnswer={noop} engineName={f.engineNameOf} busy /> },
      { name: 'collapsed', node: <DecisionCard decision={f.msaDecision()} onAnswer={noop} collapsed onExpand={noop} /> },
    ],
  },
  {
    id: 'DecisionInbox',
    group: 'Guidance',
    owner: 'W6',
    notes: 'At most three cards open at once; the rest are a counted list that opens one by one; answered Decisions stay as chips.',
    states: [
      { name: 'five-open', node: <DecisionInbox decisions={many} onAnswer={noop} /> },
      { name: 'one-answered', node: <DecisionInbox decisions={[answered]} onAnswer={noop} /> },
      { name: 'nothing-open', node: <DecisionInbox decisions={[]} onAnswer={noop} /> },
    ],
  },
  {
    id: 'NoticeRow',
    group: 'Guidance',
    owner: 'W6',
    notes: 'One notice of a Plan: severity as a shape and a word, cause, effect, the engine own words, evidence, and the fixes as buttons.',
    states: [
      { name: 'blocker-with-fix', node: <ul className="w-full"><NoticeRow notice={f.notice('ADG-LS-HEUR', 'blocker', 'Refinement-only local search is blocked while the automatic budget is on.', { cause: 'Steepest descent only refines poses.', raw: 'Warning: heuristics on', evidence: 'engine_docs', fixes: [fix] })} onFix={noop} /></ul> },
      { name: 'heads-up-grouped', node: <ul className="w-full"><NoticeRow notice={f.notice('X-HIGH-TORSIONS', 'heads_up', '41 molecules have 16+ free bonds: scores may move 1 kcal/mol between seeds')} count={41} onAcknowledge={noop} /></ul> },
      { name: 'info', node: <ul className="w-full"><NoticeRow notice={f.notice('X-REC-RIGID', 'info', 'The protein is held still for every engine here.')} /></ul> },
    ],
  },
  {
    id: 'PriceTag',
    group: 'Guidance',
    owner: 'W6',
    notes: 'Time, disk, GPU memory and risk for a choice, each with its evidence chip; where nothing was measured it says so.',
    states: [
      { name: 'estimate', node: <PriceTag seconds={{ low: 1500, high: 1900 }} diskBytes={1288490189} vramBytes={2147483648} evidence="estimate" risk="scores may move 1 kcal/mol between seeds" basis="plan:gallery" /> },
      { name: 'measured', node: <PriceTag seconds={{ low: 300, high: 420 }} evidence="measured_here" basis="plan:gallery" /> },
      { name: 'no-estimate', node: <PriceTag basis="plan:gallery" /> },
    ],
  },
  {
    id: 'QuantityFigure',
    group: 'Guidance',
    owner: 'W6',
    notes: 'A number that is a range or a size, opened by click or Enter, never by focus, so tabbing past it never takes focus away.',
    states: [
      { name: 'with-evidence', node: <QuantityFigure text="25 to 31 min" what={copy('plan.price.what_time')} basis="plan:gallery:seconds" evidence="estimate" /> },
      { name: 'plain', node: <QuantityFigure text="1.2 GB" what={copy('plan.price.what_disk')} basis="plan:gallery:disk" /> },
    ],
  },
  {
    id: 'WhyNot',
    group: 'Guidance',
    owner: 'W6',
    notes: 'The visible reason beside a disabled control, linked with aria-describedby, with a fix link when one exists.',
    states: [
      {
        name: 'with-fix',
        node: (
          <div className="flex flex-wrap items-center gap-3">
            <Button disabledReason={undefined} aria-disabled="true" aria-describedby="why-gallery" data-disabled="true">
              Use Vina-GPU
            </Button>
            <WhyNot id="why-gallery" reason="Vina-GPU needs OpenCL. This computer has none." fix={{ label: 'See why', href: '/engines/vina-gpu' }} />
          </div>
        ),
      },
      { name: 'reason-only', node: <WhyNot id="why-gallery-2" reason="Choose one of the options first." /> },
    ],
  },
  {
    id: 'Policy',
    group: 'Guidance',
    owner: 'W6',
    notes: 'A named, saved pre-answer to one class of Decision, with where it was used. There is no default policy.',
    states: [
      { name: 'used', node: <ul className="w-full"><Policy policy={{ id: 'p1', name: 'Triage', class: 'over_limit', answer: 'skip_and_list', created_at: '2026-10-13T12:00:00.000Z', description: 'For quick looks at big sets', used_by: [{ run_id: 'run1', name: 'First screen' }] }} onEdit={noop} onDelete={noop} /></ul> },
      { name: 'unused', node: <ul className="w-full"><Policy policy={{ id: 'p2', name: 'Strict', class: 'engine_cannot_honour', answer: 'skip_for_engine', created_at: '2026-10-13T12:00:00.000Z', description: '', used_by: [] }} onEdit={noop} onDelete={noop} /></ul> },
    ],
  },
  {
    id: 'Disclosure',
    group: 'Guidance',
    owner: 'W6',
    notes: 'A native fold (details and summary): keyboard operable and announced everywhere without script.',
    states: [
      { name: 'closed', node: <Disclosure summary="Fine-tuning">Settings go here.</Disclosure> },
      { name: 'open', node: <Disclosure summary="Show exact commands" open>autodock_gpu_128wi --ffile maps/tr.maps.fld</Disclosure> },
    ],
  },
  {
    id: 'SchemaForm',
    group: 'Inputs',
    owner: 'W6',
    notes: 'One control anatomy from the schema and its x-ligandry annotations: label, help, unit, the recommended band apart from the hard limit, the engine default with Reset, warnings, level.',
    states: [
      { name: 'basic', node: <SchemaForm idPrefix="g-basic" schema={schema} values={values} onChange={noop} className="w-full" /> },
      { name: 'changed-and-warning', node: <SchemaForm idPrefix="g-warn" schema={schema} values={{ ...values, nrun: 20 }} chosen={new Set(['nrun'])} notices={[{ ...f.notice('ADG-RUNS-LOW', 'heads_up', 'Fewer than 50 runs with molecules of 10+ free bonds.'), fixes: [{ id: 'raise', label: 'Raise it to 50', kind: 'apply', patch: [] }] }]} onChange={noop} onFix={noop} className="w-full" /> },
      { name: 'not-used-yet', node: <SchemaForm idPrefix="g-unused" schema={normalizeSchema({ type: 'object', properties: { variant: { type: 'string', enum: ['a', 'b'], default: 'a', 'x-ligandry': { label: 'Algorithm', help: 'Which program runs.', level: 'basic', group: 'Algorithm', honoured: false, kind: 'choice', engine_default: 'a' } } } })} values={{ variant: 'a' }} onChange={noop} className="w-full" /> },
      { name: 'nothing-to-set', node: <SchemaForm idPrefix="g-none" schema={normalizeSchema({ type: 'object', properties: {} })} values={{}} onChange={noop} className="w-full" /> },
    ],
  },
  {
    id: 'ManagedList',
    group: 'Guidance',
    owner: 'W6',
    notes: 'What Ligandry sets, read-only, with where each value came from (L4: Advanced hides controls, never facts).',
    states: [
      { name: 'with-reasons', node: <ManagedList entries={[{ key: 'seed', label: 'Random seed', value: 8415 }, { key: 'batch', label: 'Molecules per batch', value: 50, why: 'a batch lasts about 2 to 5 minutes' }]} /> },
      { name: 'none', node: <ManagedList entries={[]} /> },
    ],
  },
  {
    id: 'SettingMeta',
    group: 'Guidance',
    owner: 'W6',
    notes: 'The line under a control: the default with its unit and where it comes from, a Changed marker when the value differs, Reset (Alt+Backspace) and Compare. It states only what the server sent.',
    states: [
      { name: 'at-default', node: <SettingMeta defaultText="50 runs" defaultWhy="Balanced preset" changed={false} /> },
      { name: 'changed', node: <SettingMeta defaultText="50 runs" defaultWhy="Balanced preset" changed valueKey={80} onReset={noop} resetLabel="Reset Search repetitions (runs) to the Balanced preset" resetTo="Reset to 50 runs" compare={<p>Your value and the default.</p>} compareLabel="Search repetitions (runs)" /> },
      { name: 'changed-no-compare', node: <SettingMeta defaultText="4.0 Å" changed valueKey={12} onReset={noop} resetLabel="Reset Padding to its default" /> },
      { name: 'with-source', node: <SettingMeta defaultText="0.375 Å" defaultWhy="AutoDock's own grid spacing. A finer grid costs more time and memory." defaultBasis="AutoDock 4 default" changed={false} /> },
      { name: 'with-restore', node: <SettingMeta defaultText="7.4" changed={false} restore={{ label: 'Restore 8.0', onClick: noop }} /> },
      { name: 'marker-shown-elsewhere', node: <SettingMeta defaultText="Frozen" changed showChanged={false} onReset={noop} resetLabel="Reset" compare={<p>Your value and the default.</p>} /> },
      { name: 'defaults-loading', node: <SettingMeta changed={false} unavailableReason={copy('plan.settings.defaults_loading')} resetLabel="Reset Padding to its default" /> },
      { name: 'defaults-failed', node: <SettingMeta changed={false} unavailableReason={copy('plan.settings.defaults_failed')} resetLabel="Reset Padding to its default" /> },
    ],
  },
  {
    id: 'SettingRow',
    group: 'Inputs',
    owner: 'W6',
    notes: 'Any control with the meta line under it: the control keeps its own label, help and unit; Alt+Backspace in the row resets a changed setting.',
    states: [
      { name: 'at-default', node: <div className="w-full max-w-md"><SettingRow id="g-padding" defaultText="4.0 Å" changed={false}><NumberField label="Padding" help="Space added around the picked molecule or residues." value={4} unit="Å" decimals={1} min={0} max={20} step={0.5} onChange={noop} /></SettingRow></div> },
      { name: 'changed', node: <div className="w-full max-w-md"><SettingRow id="g-padding-c" defaultText="4.0 Å" changed valueKey={12} onReset={noop} resetLabel="Reset Padding to its default" compare={<p>Your value and the default.</p>}><NumberField label="Padding" help="Space added around the picked molecule or residues." value={12} unit="Å" decimals={1} min={0} max={20} step={0.5} onChange={noop} /></SettingRow></div> },
      { name: 'with-term-help', node: <div className="w-full max-w-md"><SettingRow id="g-ph" defaultText="7.4" changed={false}><NumberField label="Protonation pH" term="ph" help="Hydrogens are added at this pH." value={7.4} decimals={1} min={0} max={14} step={0.1} onChange={noop} /></SettingRow></div> },
      { name: 'rule-with-segments', node: <div className="w-full max-w-md"><SettingRow id="g-amides" defaultText="Frozen" changed valueKey="flexible" onReset={noop} resetLabel="Reset" compare={<p>Your value and the default.</p>}><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-[600] text-ink">Amide bonds</h3><SegmentedControl label="Amide bonds" size="sm" value="flexible" onChange={noop} options={[{ value: 'frozen', label: 'Frozen' }, { value: 'flexible', label: 'Rotate' }]} /></div></SettingRow></div> },
      { name: 'invalid', node: <div className="w-full max-w-md"><SettingRow id="g-padding-i" defaultText="4.0 Å" changed={false}><NumberField label="Padding" help="Space added around the picked molecule or residues." value={25} unit="Å" decimals={1} min={0} max={20} step={0.5} error="Padding must be at most 20.0 Å." onChange={noop} /></SettingRow></div> },
    ],
  },
  {
    id: 'AdvancedPanel',
    group: 'Guidance',
    owner: 'W6',
    notes: 'The always-findable fold of advanced settings: the title counts what changed, a change is listed while the fold is shut, a search appears above six rows, and the open state is remembered per step.',
    states: [
      { name: 'shut', node: <AdvancedPanel persistKey="gallery:shut" title="Fine-tuning" className="w-full"><p>Settings go here.</p></AdvancedPanel> },
      { name: 'shut-with-changes', node: <AdvancedPanel persistKey="gallery:changed" title="Fine-tuning" className="w-full" changed={[{ id: 'nrun', label: 'Search repetitions (runs)', from: '50 runs', to: '80 runs', onReset: noop }, { id: 'lsmet', label: 'Local-search method', from: 'ADADELTA', to: 'Solis-Wets', onReset: noop }]}><p>Settings go here.</p></AdvancedPanel> },
      { name: 'searchable', node: <AdvancedPanel persistKey="gallery:search" title="Fine-tuning" className="w-full" rowCount={9} query="" onQuery={noop}><p>Settings go here.</p></AdvancedPanel> },
    ],
  },
  {
    id: 'ErrorSummary',
    group: 'Feedback',
    owner: 'W6',
    notes: 'At the top of a step: how many settings need a fix, and a link to each. Continue is blocked with its reason while one is listed.',
    states: [
      { name: 'one', node: <ErrorSummary className="w-full" errors={[{ id: 'a', label: 'Search repetitions (runs)', message: 'must be at most 1000 runs.', fieldId: 'a' }]} /> },
      { name: 'several', node: <ErrorSummary className="w-full" errors={[{ id: 'a', label: 'Search repetitions (runs)', message: 'must be at most 1000 runs.', fieldId: 'a' }, { id: 'b', label: 'Padding', message: 'must be at most 20.0 Å.', fieldId: 'b' }]} /> },
    ],
  },
  {
    id: 'PreviewStrip',
    group: 'Feedback',
    owner: 'W6',
    notes: 'The live cost line of the step: time, GPU memory and disk from the Plan, an evidence chip, dimmed while the server recomputes; never a number from before the edit presented as the one after it.',
    states: [
      { name: 'estimate', node: <PreviewStrip label="What these settings cost" evidence="estimate" items={[{ key: 'time', legend: 'Time', value: 'about 3 h 20 min to 3 h 53 min' }, { key: 'vram', legend: 'GPU memory', value: '2.0 GB' }, { key: 'disk', legend: 'Disk', value: '1.2 GB' }, { key: 'molecules', legend: 'Molecules', value: '1,198' }]} /> },
      { name: 'updating', node: <PreviewStrip label="What these settings cost" evidence="estimate" updating updatingText="Updating the estimate..." items={[{ key: 'time', legend: 'Time', value: 'about 3 h 20 min to 3 h 53 min' }, { key: 'vram', legend: 'GPU memory', value: '2.0 GB' }]} /> },
      { name: 'nothing-yet', node: <PreviewStrip label="What these settings cost" items={[]} message="Choose molecules and an engine to see what this will cost." /> },
    ],
  },
];
