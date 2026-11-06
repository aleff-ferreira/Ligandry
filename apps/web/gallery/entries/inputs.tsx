// Inputs (UX_SPEC 8.13, owner W2): TextField, TextArea, NumberField, Slider, Select, Combobox, SegmentedControl,
// Checkbox, Switch, ChoiceCard, FileDrop, ResidueInput, SmilesInput, SeedInput.
// Validation sits below the control and is linked by id; units are never placeholders; the recommended band and the
// engine default on a Slider come from the engine schema (x-ligandry), never from the page (L2).
import { useState } from 'react';
import { copy } from '../../src/shared/messages';
import {
  Checkbox,
  ChoiceCardGroup,
  Combobox,
  FileDrop,
  NumberField,
  ProvenanceChip,
  ResidueInput,
  SeedInput,
  SegmentedControl,
  Select,
  Slider,
  SmilesInput,
  Switch,
  TextArea,
  TextField,
} from '../../src/shared/ui';
import type { GalleryEntry } from '../registry';

function NumberDemo(props: { unit?: string; min?: number; max?: number; error?: string; disabledReason?: string; start?: number | null }) {
  const [value, setValue] = useState<number | null>(props.start ?? 26.25);
  return (
    <NumberField
      label={copy('ui.settings.advanced.port')}
      help={copy('ui.number.min', { min: '1' })}
      unit={props.unit}
      min={props.min}
      max={props.max}
      decimals={2}
      value={value}
      onChange={setValue}
      error={props.error}
      disabledReason={props.disabledReason}
    />
  );
}

function SliderDemo({ recommended, engineDefault }: { recommended?: { min: number; max: number } | null; engineDefault?: number | null }) {
  const [value, setValue] = useState(100);
  return (
    <Slider
      label={copy('ui.settings.appearance.text_size')}
      help={copy('ui.settings.appearance.text_size_help')}
      value={value}
      onChange={setValue}
      min={85}
      max={150}
      step={5}
      unit="%"
      recommended={recommended ?? null}
      engineDefault={engineDefault ?? null}
    />
  );
}

function ComboboxDemo() {
  const [value, setValue] = useState('');
  return (
    <Combobox
      label={copy('ui.list.search')}
      value={value}
      onChange={setValue}
      options={[
        { value: 'adg', label: 'AutoDock-GPU' },
        { value: 'gn', label: 'GNINA' },
        { value: 'vg', label: 'Vina-GPU' },
      ]}
    />
  );
}

function SegmentedDemo() {
  const [value, setValue] = useState('comfortable');
  return (
    <SegmentedControl
      label={copy('ui.settings.appearance.density')}
      value={value}
      onChange={setValue}
      options={[
        { value: 'comfortable', label: copy('ui.settings.appearance.density_comfortable') },
        { value: 'compact', label: copy('ui.settings.appearance.density_compact') },
      ]}
    />
  );
}

function CheckboxDemo({ indeterminate, disabledReason }: { indeterminate?: boolean; disabledReason?: string }) {
  const [on, setOn] = useState(true);
  return (
    <Checkbox
      label={copy('ui.settings.appearance.patterns')}
      help={copy('ui.settings.appearance.patterns_help')}
      checked={on}
      indeterminate={indeterminate}
      disabledReason={disabledReason}
      onChange={setOn}
    />
  );
}

function SwitchDemo({ checked, disabledReason }: { checked?: boolean; disabledReason?: string }) {
  const [on, setOn] = useState(checked ?? false);
  return (
    <Switch
      label={copy('ui.settings.network.offline')}
      help={copy('ui.settings.network.offline_help')}
      checked={on}
      disabledReason={disabledReason}
      onChange={setOn}
    />
  );
}

function ChoiceDemo({ preselect }: { preselect?: boolean }) {
  const [value, setValue] = useState<string | null>(preselect ? 'skip' : null);
  return (
    <ChoiceCardGroup
      legend={copy('ui.settings.policies.class.over_limit')}
      value={value}
      onChange={setValue}
      recommendedLabel={copy('ui.action.use_this')}
      options={[
        { value: 'skip', title: copy('ui.action.open'), consequence: copy('ui.settings.policies.intro') },
        { value: 'fail', title: copy('ui.action.fix'), consequence: copy('ui.settings.policies.delete_note'), recommended: true, mark: <ProvenanceChip kind="policy" /> },
        { value: 'gated', title: copy('ui.action.remove'), consequence: copy('ui.state.gated_detail', { flag: 'bond_freeze' }), disabledReason: copy('ui.state.gated') },
      ]}
    />
  );
}

function SeedDemo({ typed }: { typed: boolean }) {
  const [seed, setSeed] = useState(8415);
  return <SeedInput value={seed} typed={typed} onChange={(v) => setSeed(v)} />;
}

function ResidueDemo({ bad }: { bad?: boolean }) {
  const [value, setValue] = useState(bad ? 'A:461, nonsense' : 'A:461, B:466');
  return <ResidueInput value={value} onChange={setValue} />;
}

function SmilesDemo({ problem }: { problem?: boolean }) {
  const [value, setValue] = useState('CC(=O)Nc1ccc(O)cc1\nc1ccccc1');
  return <SmilesInput value={value} onChange={setValue} problems={problem ? [{ line: 2, reason: copy('ui.smiles.help') }] : []} />;
}

export const inputs: GalleryEntry[] = [
  {
    id: 'TextField',
    group: 'Inputs',
    owner: 'W2',
    notes: 'Help under the label, validation below the control, both linked by id. Units never live in a placeholder.',
    states: [
      { name: 'default', node: <TextField label={copy('ui.list.search')} value="" onChange={() => undefined} /> },
      { name: 'filled', node: <TextField label={copy('ui.screens.col.name')} value="Example: TR vs 6 molecules" onChange={() => undefined} /> },
      { name: 'mono', node: <TextField label={copy('ui.settings.network.proxy')} value="http://127.0.0.1:3128" onChange={() => undefined} mono /> },
      { name: 'error', node: <TextField label={copy('ui.settings.network.proxy')} value="nonsense" onChange={() => undefined} error={copy('ui.number.not_a_number')} /> },
      { name: 'disabled-with-reason', node: <TextField label={copy('ui.settings.network.token')} value="" onChange={() => undefined} disabled help={copy('ui.state.gated')} /> },
    ],
  },
  {
    id: 'TextArea',
    group: 'Inputs',
    owner: 'W2',
    notes: 'The same frame as TextField, resizable vertically.',
    states: [{ name: 'default', node: <TextArea label={copy('ui.smiles.label')} help={copy('ui.smiles.help')} value="" onChange={() => undefined} mono /> }],
  },
  {
    id: 'NumberField',
    group: 'Inputs',
    owner: 'W2',
    notes: 'Unit suffix, steppers and the server bounds as text; formats through format.ts, never parseFloat on text.',
    states: [
      { name: 'default', node: <NumberDemo /> },
      { name: 'with-unit-and-bounds', node: <NumberDemo unit="A" min={1} max={2048} /> },
      { name: 'empty', node: <NumberDemo start={null} /> },
      { name: 'error', node: <NumberDemo error={copy('ui.number.not_a_number')} /> },
      { name: 'disabled-with-reason', node: <NumberDemo disabledReason={copy('ui.state.gated')} /> },
    ],
  },
  {
    id: 'Slider',
    group: 'Inputs',
    owner: 'W2',
    notes: 'The recommended band and the engine-default tick are drawn from the schema, never computed here.',
    states: [
      { name: 'plain', node: <SliderDemo /> },
      { name: 'recommended-band', node: <SliderDemo recommended={{ min: 95, max: 125 }} /> },
      { name: 'engine-default-tick', node: <SliderDemo recommended={{ min: 95, max: 125 }} engineDefault={100} /> },
    ],
  },
  {
    id: 'Select',
    group: 'Inputs',
    owner: 'W2',
    notes: 'A native select; a disabled option carries its reason in the option text.',
    states: [
      {
        name: 'default',
        node: (
          <Select
            label={copy('ui.settings.advanced.log_detail')}
            value="info"
            onChange={() => undefined}
            options={[
              { value: 'info', label: copy('ui.settings.advanced.log_normal') },
              { value: 'debug', label: copy('ui.settings.advanced.log_verbose') },
            ]}
          />
        ),
      },
      {
        name: 'option-disabled-with-reason',
        node: (
          <Select
            label={copy('ui.settings.appearance.home_shows')}
            value="next_step"
            onChange={() => undefined}
            options={[
              { value: 'next_step', label: copy('ui.settings.appearance.home_next') },
              { value: 'bridge', label: copy('ui.settings.appearance.home_bridge'), disabledReason: copy('ui.settings.appearance.home_help') },
            ]}
          />
        ),
      },
      { name: 'disabled-with-reason', node: <Select label={copy('ui.settings.computer.gpus')} value="" onChange={() => undefined} options={[]} disabledReason={copy('ui.settings.computer.no_gpu')} /> },
    ],
  },
  { id: 'Combobox', group: 'Inputs', owner: 'W2', notes: 'ARIA combobox: arrows move, Enter picks, Esc closes.', states: [{ name: 'default', node: <ComboboxDemo /> }] },
  { id: 'SegmentedControl', group: 'Inputs', owner: 'W2', notes: 'A radio group drawn as segments; arrows move, Space selects.', states: [{ name: 'default', node: <SegmentedDemo /> }] },
  {
    id: 'Checkbox',
    group: 'Inputs',
    owner: 'W2',
    notes: 'Radix checkbox with a real label; the indeterminate state is a dash, never an empty box.',
    states: [
      { name: 'default', node: <CheckboxDemo /> },
      { name: 'indeterminate', node: <CheckboxDemo indeterminate /> },
      { name: 'disabled-with-reason', node: <CheckboxDemo disabledReason={copy('ui.state.gated')} /> },
    ],
  },
  {
    id: 'Switch',
    group: 'Inputs',
    owner: 'W2',
    notes: 'Label left, switch right; the reason sits under the label when it is disabled.',
    states: [
      { name: 'off', node: <SwitchDemo /> },
      { name: 'on', node: <SwitchDemo checked /> },
      { name: 'disabled-with-reason', node: <SwitchDemo disabledReason={copy('ui.state.gated')} /> },
    ],
  },
  {
    id: 'ChoiceCard',
    group: 'Inputs',
    owner: 'W2',
    notes: 'A fieldset with a legend; nothing is preselected unless the caller says so, and a risky option never is (L5).',
    states: [
      { name: 'nothing-preselected', node: <ChoiceDemo /> },
      { name: 'answered', node: <ChoiceDemo preselect /> },
    ],
  },
  {
    id: 'FileDrop',
    group: 'Inputs',
    owner: 'W2',
    notes: 'A drop zone with a button twin: the button is the keyboard and screen-reader path (9.1 2.5.1).',
    states: [
      { name: 'default', node: <FileDrop label={copy('ui.targets.add')} accept=".pdb,.cif,.pdbqt" formats=".pdb, .cif, .pdbqt" onFiles={() => undefined} /> },
      {
        name: 'chosen',
        node: (
          <FileDrop
            label={copy('ui.targets.add')}
            accept=".pdb"
            formats=".pdb, .cif, .pdbqt"
            onFiles={() => undefined}
            chosen={[new File(['ATOM'], 'tr.pdb', { type: 'chemical/x-pdb' })]}
          />
        ),
      },
      { name: 'disabled-with-reason', node: <FileDrop label={copy('ui.targets.add')} accept=".pdb" formats=".pdb" onFiles={() => undefined} disabledReason={copy('ui.state.gated')} /> },
    ],
  },
  {
    id: 'ResidueInput',
    group: 'Inputs',
    owner: 'W2',
    notes: 'Syntax only in the browser; what a residue means is the server-s answer (L11).',
    states: [
      { name: 'valid', node: <ResidueDemo /> },
      { name: 'invalid-token', node: <ResidueDemo bad /> },
    ],
  },
  {
    id: 'SmilesInput',
    group: 'Inputs',
    owner: 'W2',
    notes: 'Counts the lines and names the first line with a problem.',
    states: [
      { name: 'default', node: <SmilesDemo /> },
      { name: 'line-problem', node: <SmilesDemo problem /> },
    ],
  },
  {
    id: 'SeedInput',
    group: 'Inputs',
    owner: 'W2',
    notes: 'A seed is concrete and recorded (L9): the value is shown, re-rolling is a button, typing fixes it.',
    states: [
      { name: 'chosen-for-you', node: <SeedDemo typed={false} /> },
      { name: 'typed-by-you', node: <SeedDemo typed /> },
    ],
  },
];
