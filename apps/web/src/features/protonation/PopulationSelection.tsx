import { useState } from 'react';
import { Button } from '../../shared/ui';
import { label, type State } from './model';

export function PopulationSelection({
  doc,
  index,
  selected,
  locked,
  onAdd,
}: {
  doc: { points: number[]; states: Pick<State, 'id' | 'populations'>[] };
  index: number;
  selected: string[];
  locked: boolean;
  onAdd: (ids: string[]) => void;
}) {
  const [minimum, setMinimum] = useState('1');
  const [range, setRange] = useState(false);
  const cutoff = Number(minimum);
  const valid = minimum.trim() !== '' && Number.isFinite(cutoff) && cutoff >= 0 && cutoff <= 100;
  const matches = valid
    ? doc.states.filter((s) => {
        const values = range ? s.populations : [s.populations[index]];
        return values.some((value) => value != null && value >= cutoff / 100);
      })
    : [];
  const missing = matches.filter((s) => !selected.includes(s.id)).map((s) => s.id);
  return (
    <details className="rounded-2 border border-line px-3 py-2 text-sm">
      <summary className="cursor-pointer font-semibold">{label('population_select')}</summary>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="grid gap-1">
          {label('minimum_percent')}
          <input
            className="w-28 rounded-2 border border-line bg-surface px-2 py-1"
            type="number"
            min="0"
            max="100"
            step="any"
            value={minimum}
            disabled={locked}
            aria-invalid={!valid}
            onChange={(e) => setMinimum(e.target.value)}
          />
        </label>
        <label className="grid gap-1">
          {label('population_scope')}
          <select
            className="rounded-2 border border-line bg-surface px-2 py-1"
            value={range ? 'range' : 'point'}
            disabled={locked}
            onChange={(e) => setRange(e.target.value === 'range')}
          >
            <option value="point">{label('population_at', { ph: doc.points[index]! })}</option>
            <option value="range">
              {label('population_range', { lower: doc.points[0]!, upper: doc.points[doc.points.length - 1]! })}
            </option>
          </select>
        </label>
        <Button
          disabledReason={
            locked
              ? label('saving')
              : !valid
                ? label('percent_range')
                : !missing.length
                  ? label('none_to_add')
                  : undefined
          }
          onClick={() => onAdd(missing)}
        >
          {label('add_matches', { n: missing.length })}
        </Button>
      </div>
      <p role="status" className="mt-2 text-ink-2">
        {valid
          ? label('selected_matches', { n: matches.length - missing.length, total: matches.length })
          : label('percent_range')}
      </p>
    </details>
  );
}
