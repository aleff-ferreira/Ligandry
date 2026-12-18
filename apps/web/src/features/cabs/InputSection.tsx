// Step 1 of a new study: what it works on. A protein (a target, and which of its chains), a peptide (a sequence, checked as it is typed, and optionally its secondary
// structure) or both, and for a docking a hint of where on the protein the peptide should go, taken from the target's own saved pockets. Nothing is checked twice:
// what can be known from the text is said here as the person types, and everything else is the server's to refuse, at the field it names.
// @copy-sections: results.cabs
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useMemo } from 'react';
import { fetchText, keys, receptorQuery, receptorsQuery, STALE, type CabsCapabilities } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { Checkbox, EmptyState, Select, Skeleton, Switch, TextArea, TextField } from '../../shared/ui';
import { readDisulfides, readSecondary, readSequence, type CabsForm } from './model';
import { residuesInBox } from './site';

export interface InputSectionProps {
  form: CabsForm;
  patch: (change: Partial<CabsForm>) => void;
  capabilities: CabsCapabilities | undefined;
  /** What the server said about each field of the request it refused, by the request's own path (`peptide.sequence`). */
  fieldErrors: Record<string, string>;
  /** Tells the page which residues the chosen pocket holds, so the request can carry them. */
  onSite: (residues: string[]) => void;
}

function TargetPicker({ form, patch, fieldErrors, onSite }: Omit<InputSectionProps, 'capabilities'>) {
  const targets = useQuery(receptorsQuery());
  const target = useQuery({ ...receptorQuery(form.targetId), enabled: form.targetId !== '' });
  const proteinChains = (target.data?.chains ?? []).filter((c) => c.kind === 'protein');
  const chosen = form.chains ?? proteinChains.map((c) => c.id);
  const chosenKey = chosen.join(',');
  const pockets = target.data?.pockets ?? [];
  const pocket = pockets.find((p) => p.id === form.site);
  // The target's own file, the one the 3D view of the target draws: the residues of the pocket are read from it.
  const structure = useQuery({
    queryKey: [...keys.receptor(form.targetId), 'structure', 'cleaned'],
    queryFn: () => fetchText(`/api/receptors/${encodeURIComponent(form.targetId)}/structure?view=cleaned`),
    enabled: form.kind === 'dock' && Boolean(pocket),
    staleTime: STALE.catalogue,
  });
  const residues = useMemo(() => (pocket && structure.data ? residuesInBox(structure.data, pocket.box, chosenKey ? chosenKey.split(',') : []) : []), [pocket, structure.data, chosenKey]);
  const residuesKey = residues.join(' ');
  useEffect(() => {
    onSite(residuesKey ? residuesKey.split(' ') : []);
  }, [onSite, residuesKey]);

  if (targets.isPending) return <Skeleton lines={2} label={copy('ui.state.loading')} />;
  const list = targets.data ?? [];
  if (list.length === 0) {
    return (
      <EmptyState
        sentence={copy('results.cabs.new.no_targets')}
        action={
          <Link to="/targets" className="text-sm">
            {copy('results.cabs.new.add_target')}
          </Link>
        }
      />
    );
  }
  return (
    <div className="space-y-4" data-cabs-target="">
      <Select
        label={copy('results.cabs.new.target')}
        help={copy('results.cabs.new.target_help')}
        value={form.targetId}
        placeholder={copy('results.cabs.new.target_placeholder')}
        error={fieldErrors.target_id}
        onChange={(id) => patch({ targetId: id, chains: null, site: '' })}
        options={list.map((r) => ({ value: r.id, label: `${r.name} · ${copy('results.cabs.studio.residues', { count: r.residues, n: formatCount(r.residues) })}` }))}
      />
      {form.targetId && target.isPending ? <Skeleton lines={1} label={copy('ui.state.loading')} /> : null}
      {proteinChains.length > 0 ? (
        <fieldset className="space-y-2" data-cabs-chains="">
          <legend className="text-sm font-[500] text-ink">{copy('results.cabs.new.chains')}</legend>
          <p className="text-sm text-ink-2">{copy('results.cabs.new.chains_help')}</p>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {proteinChains.map((c) => (
              <Checkbox
                key={c.id}
                label={`${c.id} · ${copy('results.cabs.studio.residues', { count: c.residues, n: formatCount(c.residues) })}`}
                checked={chosen.includes(c.id)}
                onChange={(on) => {
                  const next = on ? [...chosen, c.id] : chosen.filter((x) => x !== c.id);
                  patch({ chains: next.length === proteinChains.length ? null : next });
                }}
                disabledReason={chosen.length === 1 && chosen.includes(c.id) ? copy('results.cabs.new.chains_one') : undefined}
              />
            ))}
          </div>
          {fieldErrors.chains ? (
            <p className="text-sm text-crit-text" role="alert">
              {fieldErrors.chains}
            </p>
          ) : null}
        </fieldset>
      ) : null}
      {form.kind === 'dock' && form.targetId ? (
        <div className="space-y-2" data-cabs-site="">
          <Select
            label={copy('results.cabs.new.site')}
            help={copy('results.cabs.new.site_help')}
            value={form.site}
            placeholder={copy('results.cabs.new.site_none')}
            onChange={(id) => patch({ site: id === '__none' ? '' : id })}
            options={[{ value: '__none', label: copy('results.cabs.new.site_none') }, ...pockets.map((p) => ({ value: p.id, label: p.name }))]}
          />
          {pocket ? (
            <p className="text-sm text-ink-2" data-cabs-site-count={residues.length}>
              {structure.isPending ? copy('ui.state.loading') : copy('results.cabs.new.site_residues', { count: residues.length, n: formatCount(residues.length), name: pocket.name })}
            </p>
          ) : pockets.length === 0 ? (
            <p className="text-sm text-ink-3">{copy('results.cabs.new.site_no_pockets')}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function PeptideFields({ form, patch, capabilities, fieldErrors }: Omit<InputSectionProps, 'onSite'>) {
  const read = useMemo(() => readSequence(form.sequence), [form.sequence]);
  const secondary = useMemo(() => readSecondary(form.secondary, read.sequence.length), [form.secondary, read.sequence.length]);
  const bonds = useMemo(() => readDisulfides(form.disulfides), [form.disulfides]);
  const modeller = capabilities?.cyclic === true;
  const first = read.invalid[0];
  const sequenceError = first
    ? copy('results.cabs.new.sequence_invalid', { position: first.position, char: first.char, count: read.invalid.length, n: formatCount(read.invalid.length) })
    : fieldErrors['peptide.sequence'];
  const secondaryError =
    secondary.problem === 'letters'
      ? copy('results.cabs.new.secondary_letters')
      : secondary.problem === 'length'
        ? copy('results.cabs.new.secondary_length', { got: secondary.value.length, want: read.sequence.length })
        : fieldErrors['peptide.secondary_structure'];
  return (
    <div className="space-y-4" data-cabs-peptide="">
      <div className="space-y-1">
        <TextArea
          label={copy('results.cabs.new.sequence')}
          help={copy('results.cabs.new.sequence_help')}
          value={form.sequence}
          onChange={(e) => patch({ sequence: e.target.value })}
          rows={3}
          mono
          spellCheck={false}
          autoCapitalize="characters"
          autoComplete="off"
          error={sequenceError}
          required
          data-cabs-sequence=""
        />
        <p className="num text-sm text-ink-2" aria-live="polite" data-cabs-residue-count={read.sequence.length}>
          {read.sequence.length > 0 ? copy('results.cabs.new.sequence_count', { count: read.sequence.length, n: formatCount(read.sequence.length) }) : copy('results.cabs.new.sequence_empty')}
        </p>
      </div>
      <TextField
        label={copy('results.cabs.new.secondary')}
        help={copy('results.cabs.new.secondary_help')}
        value={form.secondary}
        onChange={(e) => patch({ secondary: e.target.value })}
        mono
        spellCheck={false}
        autoComplete="off"
        error={secondaryError}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Switch
          label={copy('results.cabs.new.cyclic')}
          help={copy('results.cabs.new.cyclic_help')}
          checked={form.cyclic && modeller}
          onChange={(on) => patch({ cyclic: on })}
          disabledReason={modeller ? undefined : copy('results.cabs.new.needs_modeller')}
        />
        <TextField
          label={copy('results.cabs.new.disulfides')}
          help={copy('results.cabs.new.disulfides_help')}
          value={modeller ? form.disulfides : ''}
          onChange={(e) => patch({ disulfides: e.target.value })}
          mono
          autoComplete="off"
          error={modeller && bonds === null ? copy('results.cabs.new.disulfides_bad') : fieldErrors['peptide.disulfides']}
          disabledReason={modeller ? undefined : copy('results.cabs.new.needs_modeller')}
        />
      </div>
    </div>
  );
}

export function InputSection({ form, patch, capabilities, fieldErrors, onSite }: InputSectionProps) {
  return (
    <div className="space-y-6">
      {form.kind !== 'peptide' ? <TargetPicker form={form} patch={patch} fieldErrors={fieldErrors} onSite={onSite} /> : null}
      {form.kind !== 'flex' ? <PeptideFields form={form} patch={patch} capabilities={capabilities} fieldErrors={fieldErrors} /> : null}
    </div>
  );
}
