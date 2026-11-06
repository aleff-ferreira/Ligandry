// RigidAcknowledgement (UX_SPEC 5.4, FX-2, U3, owner W7): the ONLY place in the interface that may write the rigid mode.
// The dialog states what rigid means in the owner's own terms, the safe button is the default (it holds the focus when
// the dialog opens, and Escape is the same answer), the dangerous button stays disabled until the box is ticked and says
// why, and the result is the acknowledgement record `{ack:user, at, molecules, text_version, reason?}` plus the patch the
// caller sends to the draft. Lint `no-rigid-assignment`, HT02 and the unit test all hold every other file to this.
import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useRef, useState } from 'react';
import { copy } from '../messages';
import { Button, Checkbox, TextArea } from '../ui';
import type { Ack } from './types';

/** The patch for `flexibility` that only this component builds. */
export interface RigidPatch {
  mode?: 'rigid';
  ack: Ack;
  ligands?: Record<string, { mode: 'rigid' }>;
}

export interface RigidAcknowledgementResult {
  ack: Ack;
  patch: RigidPatch;
}

export interface RigidAcknowledgementProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** How many molecules would be docked as rigid bodies: the server's own number (the selected set, or the Decision's). */
  molecules: number;
  /** `set` is the third mode card; `molecule` is one named molecule (the answer to a Decision), acknowledged once per screen. */
  scope?: { kind: 'set' } | { kind: 'molecule'; name: string };
  onAcknowledge: (result: RigidAcknowledgementResult) => void;
}

function AcknowledgementBody({ molecules, scope, onClose, onAcknowledge }: { molecules: number; scope: NonNullable<RigidAcknowledgementProps['scope']>; onClose: () => void; onAcknowledge: RigidAcknowledgementProps['onAcknowledge'] }) {
  const [reason, setReason] = useState('');
  const [understood, setUnderstood] = useState(false);
  const safeRef = useRef<HTMLButtonElement>(null);

  const confirm = () => {
    const ack: Ack = {
      ack: 'user',
      at: new Date().toISOString(),
      molecules,
      text_version: copy('flex.ack.text_version'),
      reason: reason.trim() === '' ? null : reason.trim(),
    };
    const patch: RigidPatch = scope.kind === 'set' ? { mode: 'rigid', ack } : { ack, ligands: { [scope.name]: { mode: 'rigid' } } };
    onAcknowledge({ ack, patch });
    onClose();
  };

  return (
    <RadixDialog.Content
      className="glass fixed left-1/2 top-1/2 z-[var(--z-dialog)] max-h-[calc(100vh-2*var(--gutter))] w-[min(34rem,calc(100vw-2*var(--gutter)))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-3 border-2 border-ink p-6 shadow-modal"
      data-rigid-ack-dialog=""
      onOpenAutoFocus={(event) => {
        // The default button is the safe one: it holds the focus, so Enter and Space can never confirm a rigid body.
        event.preventDefault();
        safeRef.current?.focus();
      }}
    >
      <RadixDialog.Title className="pr-10 text-lg font-[600] text-ink">{copy('flex.ack.title', { count: molecules })}</RadixDialog.Title>
      <RadixDialog.Description asChild>
        <div className="mt-3 space-y-2 text-ink-2">
          <p>{copy('flex.ack.body')}</p>
          <p>{copy('flex.ack.suits')}</p>
        </div>
      </RadixDialog.Description>
      <div className="mt-4 space-y-4">
        <TextArea label={copy('flex.ack.reason')} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
        <Checkbox label={copy('flex.ack.understand')} checked={understood} onChange={setUnderstood} />
      </div>
      <div className="mt-6 flex flex-wrap items-start justify-between gap-3">
        <Button ref={safeRef} variant="primary" onClick={onClose} data-ack-safe="">
          {copy('flex.ack.keep')}
        </Button>
        <Button variant="danger" onClick={confirm} disabledReason={understood ? undefined : copy('flex.ack.why_disabled')} data-ack-confirm="">
          {copy('flex.ack.confirm', { count: molecules })}
        </Button>
      </div>
      <RadixDialog.Close asChild>
        <Button variant="ghost" size="sm" aria-label={copy('ui.dialog.close')} className="absolute right-3 top-3 w-8 px-0">
          <span className="inline-flex" aria-hidden="true">
            <X size={16} />
          </span>
        </Button>
      </RadixDialog.Close>
    </RadixDialog.Content>
  );
}

export function RigidAcknowledgement({ open, onOpenChange, molecules, scope = { kind: 'set' }, onAcknowledge }: RigidAcknowledgementProps) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[var(--z-dialog)] bg-scrim" />
        <AcknowledgementBody molecules={molecules} scope={scope} onClose={() => onOpenChange(false)} onAcknowledge={onAcknowledge} />
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
