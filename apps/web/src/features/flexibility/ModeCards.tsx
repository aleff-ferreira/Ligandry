// The three mode cards of 5.4 (a radio group): Let every free bond move (default, Recommended), Keep some bonds fixed, and
// Rigid body (your choice), bordered with a warning shape and disabled with a visible reason while `fixed_shape_mode` is
// false (FX-2). This component never sets the rigid mode: choosing the third card only asks for the acknowledgement, which
// lives in `shared/chem` (U3).
import { useId } from 'react';
import { copy } from '../../shared/messages';
import { planField, WhyNot } from '../../shared/plan';
import { Button, RigidStamp, StateGlyph, Tag, cn } from '../../shared/ui';

type Mode = 'flexible' | 'custom' | 'rigid';

export interface ModeCardsProps {
  /** The mode the plan reports (derived by the server), else the draft's. */
  mode: Mode;
  /** Capability `fixed_shape_mode`. */
  rigidAvailable: boolean;
  /** The reason the third card is disabled, in words (`Not available yet in this version`). */
  rigidWhyNot?: string;
  /** How many molecules a rigid choice would apply to, from the server. */
  molecules?: number | null;
  onFlexible: () => void;
  onCustom: () => void;
  /** Opens the acknowledgement; nothing is chosen until it is confirmed there. */
  onRigid: () => void;
  onSwitchBack: () => void;
  busy?: boolean;
  /** Why no card can be changed (the screen exists, FX-11); the cards stay visible and say so in words. */
  lockedReason?: string;
}

export function ModeCards({ mode, rigidAvailable, rigidWhyNot, molecules, onFlexible, onCustom, onRigid, onSwitchBack, busy = false, lockedReason }: ModeCardsProps) {
  const uid = useId();
  const name = `mode-${uid}`;
  const rigidWhy = `${uid}-rigid-why`;
  const lockedWhy = `${uid}-locked-why`;
  const locked = Boolean(lockedReason);
  const card = (checked: boolean) => cn('grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 rounded-2 border bg-surface-1 p-4 hover:bg-hover', checked ? 'border-ink bg-surface-2' : 'border-line-2');
  const radio = 'mt-1 row-span-3 h-5 w-5 shrink-0 accent-[var(--ink-1)]';
  return (
    <fieldset className="min-w-0 space-y-3 border-0 p-0" data-mode-cards="" {...planField('flexibility', 'mode')} aria-busy={busy || undefined} disabled={locked} aria-describedby={locked ? lockedWhy : undefined}>
      <legend className="mb-2 text-sm font-[600] text-ink">{copy('flex.mode.legend')}</legend>
      <div role="radiogroup" aria-label={copy('flex.mode.legend')} className="grid gap-3 md:grid-cols-3">
        <label className={card(mode === 'flexible')} data-mode-card="flexible">
          <input type="radio" name={name} className={radio} checked={mode === 'flexible'} disabled={locked} onChange={() => (locked ? undefined : onFlexible())} />
          <span className="font-[600] text-ink">{copy('flex.mode.flexible.title')}</span>
          <span className="w-fit">
            <Tag>{copy('flex.mode.recommended')}</Tag>
          </span>
          <span className="text-sm text-ink-2">{copy('flex.mode.flexible.text')}</span>
        </label>
        <label className={card(mode === 'custom')} data-mode-card="custom">
          <input type="radio" name={name} className={radio} checked={mode === 'custom'} disabled={locked} onChange={() => (locked ? undefined : onCustom())} />
          <span className="font-[600] text-ink">{copy('flex.mode.custom.title')}</span>
          <span className="text-sm text-ink-2">{copy('flex.mode.custom.text', { n: copy('flex.mode.custom.example_n') })}</span>
        </label>
        <div className="space-y-2" {...planField('flexibility', 'rigid')}>
          <label className={cn(card(mode === 'rigid'), 'border-2', rigidAvailable ? 'border-ink' : 'cursor-not-allowed border-line-2 opacity-90')} data-mode-card="rigid">
            <input
              type="radio"
              name={name}
              className={radio}
              checked={mode === 'rigid'}
              disabled={!rigidAvailable || locked}
              aria-describedby={rigidAvailable ? undefined : rigidWhy}
              onChange={() => {
                if (rigidAvailable && !locked) onRigid();
              }}
              // A radio that is already checked cannot fire onChange again, and a card for a set that is not rigid only asks.
              onClick={() => {
                if (rigidAvailable && !locked && mode !== 'rigid') onRigid();
              }}
            />
            <span className="inline-flex items-center gap-2 font-[600] text-ink">
              <StateGlyph kind="heads_up" size={16} />
              {copy('flex.mode.rigid.title')}
            </span>
            <span className="text-sm font-[500] text-ink">{copy('flex.mode.rigid.not_recommended')}</span>
            <span className="text-sm text-ink-2">{copy('flex.mode.rigid.text')}</span>
          </label>
          {!rigidAvailable ? <WhyNot id={rigidWhy} reason={rigidWhyNot ?? copy('ui.state.gated')} /> : null}
        </div>
      </div>
      {lockedReason ? <WhyNot id={lockedWhy} reason={lockedReason} /> : null}
      {mode === 'rigid' ? (
        <div className="flex flex-wrap items-center gap-3 rounded-2 border-2 border-ink p-3" role="status" data-rigid-on="">
          <RigidStamp />
          <p className="min-w-0 flex-1 text-sm text-ink">{molecules ? copy('flex.mode.rigid.on', { count: molecules }) : copy('flex.mode.rigid.not_recommended')}</p>
          {locked ? null : (
            <Button onClick={onSwitchBack} data-switch-back="">
              {copy('flex.mode.switch_back')}
            </Button>
          )}
        </div>
      ) : null}
    </fieldset>
  );
}
