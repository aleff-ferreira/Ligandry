// Clearing space, with the preview first (UX_SPEC 7.1 Storage card, S16): every action lists exactly what goes and how
// much it frees before anything is deleted, only Ligandry's own caches, maps nobody used for a while and screens the
// person listed are ever offered, and nothing is deleted automatically (I-11).
import { useEffect, useState } from 'react';
import { api, asAppError, unwrap, type AppError } from '../api';
import { formatBytes } from '../lib';
import { copy } from '../messages';
import { Button, Dialog, Skeleton } from '../ui';
import { useJobRun } from './jobs';
import type { JobRef, StorageCleanPreview } from './types';

export interface StorageCleanDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actionIds: string[];
  /** Called once the clean-up job finished, so the caller can read the space again. */
  onDone?: () => void;
}

export function StorageCleanDialog({ open, onOpenChange, actionIds, onDone }: StorageCleanDialogProps) {
  const [preview, setPreview] = useState<StorageCleanPreview | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const job = useJobRun((finished, err) => {
    if (err) setError(err);
    else if (finished?.status === 'failed') setError(null);
    onDone?.();
    if (!err && finished?.status === 'finished') onOpenChange(false);
  });
  const key = actionIds.join(',');

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setPreview(null);
    setError(null);
    api
      .POST('/api/storage/clean', { body: { actions: actionIds, preview: true } })
      .then((r) => {
        if (alive) setPreview(unwrap(r) as StorageCleanPreview);                 // `preview: true` answers the preview, `preview: false` a job (202)
      })
      .catch((e: unknown) => {
        if (alive) setError(asAppError(e));
      });
    return () => {
      alive = false;
    };
    // The preview is for exactly these actions; a new list is a new preview.
  }, [open, key]);

  const busy = job.status === 'starting' || job.status === 'running';
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={copy('engines.manage.storage.preview_title')}
      description={copy('engines.manage.storage.preview_body')}
      actions={
        <>
          <Button onClick={() => onOpenChange(false)}>{copy('engines.manage.storage.keep')}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabledReason={preview ? undefined : copy('engines.manage.storage.preview_wait')}
            onClick={() => job.start(async () => unwrap(await api.POST('/api/storage/clean', { body: { actions: actionIds, preview: false } })) as JobRef)}
          >
            {preview ? copy('engines.manage.storage.confirm', { size: formatBytes(preview.frees_bytes) }) : copy('engines.manage.storage.confirm_plain')}
          </Button>
        </>
      }
    >
      {error ? <p className="text-sm text-crit-text" role="alert">{error.title}</p> : null}
      {!preview && !error ? <Skeleton lines={3} label={copy('ui.state.loading')} /> : null}
      {preview ? (
        <ul className="space-y-1 text-sm" data-clean-preview="">
          {preview.removes.map((item) => (
            <li key={item.path} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-1 last:border-0">
              <span>
                <span className="text-ink">{item.what}</span> <span className="mono break-all text-xs text-ink-3">{item.path}</span>
              </span>
              <span className="num text-ink-2">{formatBytes(item.bytes)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Dialog>
  );
}
