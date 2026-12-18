// @copy-sections: results.approval
import { RefreshCw } from 'lucide-react';
import { useId } from 'react';
import { formatClock, formatCount, formatDecimal, formatPercent } from '../lib';
import { copy } from '../messages';
import { automatic, gpuLabel, stationLabel, type Condition, type Device } from './placement';
import { placementLabel, type usePlacement } from './usePlacement';
import './placement.css';

type Controls = ReturnType<typeof usePlacement>;

const readout = (value: number) => formatDecimal(value / 1024, 1);
const states: Record<Condition, () => string> = {
  ready: () => copy('results.approval.placement.ready'),
  busy: () => copy('results.approval.placement.busy'),
  leased: () => copy('results.approval.placement.leased'),
  cooling: () => copy('results.approval.placement.cooling'),
  capacity: () => copy('results.approval.placement.capacity'),
  memory: () => copy('results.approval.placement.memory'),
  small: () => copy('results.approval.placement.small'),
  missing: () => copy('results.approval.placement.missing'),
  unverified: () => copy('results.approval.placement.unverified'),
};

function Memory({ device, minimum }: { device: Device; minimum: number }) {
  const { free_mib: available, memory_mib: total } = device;
  const width = formatPercent(Math.min(1, Math.max(0, available / Math.max(total, 1))), 1);
  return (
    <span className="placement-memory mono" title={copy('results.approval.placement.free_note')}>
      <span className="placement-track" aria-hidden="true">
        <span style={{ width: Math.min(100, Math.max(0, (100 * available) / Math.max(total, 1))) + '%' }} />
        {minimum > 0 && minimum <= total ? <i style={{ insetInlineStart: (100 * minimum) / total + '%' }} /> : null}
      </span>
      <span className="sr-only">{copy('results.approval.placement.free_note')} {width}</span>
      <span>{copy('results.approval.placement.units', { free: readout(available), total: readout(total) })}</span>
    </span>
  );
}

function placementNote({ reason, summary, choice, inventory, pinned }: Controls) {
  if (reason) return reason;
  if (summary.waiting) return copy('results.approval.placement.waiting');
  if (inventory && !summary.ready) return copy('results.approval.placement.none');
  if (!pinned) return copy('results.approval.placement.auto_note');
  if (summary.station) return copy('results.approval.placement.station_note');
  if (choice.mode === 'fit') return copy('results.approval.placement.fit_reason');
  if (choice.mode === 'free') return copy('results.approval.placement.free_reason');
  return copy('results.approval.placement.card_note');
}

export function ComputePlacement({ controls, next = false }: { controls: Controls; next?: boolean }) {
  const group = useId();
  const { inventory, choice, select, summary, loading, fetching, refresh } = controls;
  const { nodes, ready, total, minimum, fit, free } = summary;
  const reserve = summary.card?.state === 'ready' && minimum > 0 ? summary.card.device.free_mib - minimum : null;
  const shortcuts = [
    { mode: 'fit', card: fit, label: copy('results.approval.placement.fit'), help: copy('results.approval.placement.fit_note') },
    { mode: 'free', card: free, label: copy('results.approval.placement.free'), help: copy('results.approval.placement.free_help') },
  ] as const;
  return (
    <section data-placement="" aria-labelledby={group + '-title'} className="placement">
      <div className="placement-heading">
        <h2 className="font-display" id={group + '-title'}>{copy('results.approval.placement.title')}</h2>
        <div className="placement-sync">
          <span className="mono" data-ready-count={ready}>
            {inventory ? copy('results.approval.placement.ready_count', { n: formatCount(ready), total: formatCount(total) }) : loading ? copy('ui.state.loading') : copy('results.approval.placement.unknown_time')}
          </span>
          <button type="button" onClick={refresh} disabled={fetching} aria-label={copy('results.approval.placement.refresh')} title={copy('results.approval.placement.refresh')}>
            <RefreshCw size={16} aria-hidden="true" strokeWidth={1.7} />
          </button>
        </div>
      </div>
      <div className="placement-choices">
        <div className="placement-modes">
          <button type="button" aria-pressed={choice.mode === 'auto'} title={copy('results.approval.placement.no_pin')} onClick={() => select(automatic)}>{copy('results.approval.placement.auto')}</button>
          {shortcuts.map(({ mode, card, label, help }) => (
            <button key={mode} type="button" aria-label={label} aria-pressed={choice.mode === mode} disabled={!card} aria-describedby={group + mode} title={card ? help + ' ' + placementLabel(card.target) : help} onClick={() => card && select({ mode, target: card.target })}>
              {label}
              <span className="sr-only" id={group + mode}>{card ? copy('results.approval.placement.suggested', { strategy: help, device: placementLabel(card.target) }) : help}</span>
            </button>
          ))}
        </div>
        <span className="placement-key">{copy('results.approval.placement.memory_label')} · {copy('results.approval.placement.load')}</span>
        {minimum > 0 ? <span className="mono placement-floor">{copy('results.approval.placement.floor', { n: formatCount(minimum) })}</span> : null}
        {next ? <span className="placement-floor">{copy('results.approval.placement.next')}</span> : null}
      </div>
      {!loading && !inventory ? <p role="alert" className="placement-warning">{copy('results.approval.placement.no_data')}</p> : null}
      {inventory && !nodes.some(({ node }) => node.id !== 'coordinator') ? <p className="placement-warning">{copy('results.approval.placement.no_report')}</p> : null}
      <fieldset className="placement-nodes">
        <legend className="sr-only">{copy('results.approval.placement.legend')}</legend>
        {nodes.map(({ node, cards, compatible }) => (
          <div className="placement-node" key={node.id} data-station={node.id}>
            <div className="placement-station" data-chosen={node.id === choice.target || undefined}>
              <h3>{stationLabel(node.id)}</h3>
              {node.online ? (
                <span className="placement-specs" title={copy('results.approval.placement.resources', { ram: formatCount(Math.floor((node.available_mib ?? 0) / 1024)), disk: formatCount(node.scratch_free_gib ?? 0) })}>
                  {copy('results.approval.placement.cpu_ram', { n: formatCount(node.cpu_threads ?? 0), ram: formatCount(Math.round((node.ram_mib ?? 0) / 1024)) })}
                </span>
              ) : <span className="placement-warning">{copy('results.approval.placement.offline')}</span>}
              {node.checked ? <time className="mono" dateTime={new Date(node.checked * 1000).toISOString()}>{copy('results.approval.placement.checked', { time: formatClock(node.checked * 1000) })}</time> : null}
              <label className="placement-any">
                <input type="radio" name={group} checked={choice.target === node.id} disabled={!compatible} onChange={() => select({ mode: 'manual', target: node.id })} />
                <span className="sr-only">{stationLabel(node.id)}</span>
                {copy('results.approval.placement.any')}
              </label>
            </div>
            {cards.map(({ device, state, compatible: allowed, target }) => (
              <label key={device.index} className="placement-row" data-chosen={choice.target === target || undefined} data-condition={state} data-device={node.id + ':' + device.index}>
                <input type="radio" name={group} checked={choice.target === target} disabled={!allowed} onChange={() => select({ mode: 'manual', target })} />
                <span className="sr-only">{stationLabel(node.id)}</span>
                <span className="placement-slot mono">{copy('results.approval.placement.gpu', { index: formatCount(device.index) })}</span>
                <span className="placement-name" title={device.name}>{gpuLabel(device.name)}</span>
                <Memory device={device} minimum={minimum} />
                <span className="placement-load mono" title={copy('results.approval.placement.load')}>
                  <span className="sr-only">{copy('results.approval.placement.load')}</span>
                  {formatPercent(device.load / 100)}
                </span>
                <span className="placement-temp mono" title={copy('results.approval.placement.temp_note')}>{copy('results.approval.placement.temperature', { n: formatCount(device.temperature) })}</span>
                <span className="placement-state">{states[state]()}</span>
              </label>
            ))}
          </div>
        ))}
      </fieldset>
      <p role="status" aria-atomic="true" className="placement-caption" data-wait={summary.waiting || summary.blocked || undefined}>
        <strong>{controls.label}</strong>
        <span>{placementNote(controls)}</span>
        {reserve !== null ? <small className="mono" aria-live="off">{copy('results.approval.placement.reserve', { n: formatCount(reserve) })}</small> : null}
      </p>
    </section>
  );
}
