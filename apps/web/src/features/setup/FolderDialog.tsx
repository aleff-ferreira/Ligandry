// Choosing another install folder (UX_SPEC 3.6 Check, states S17, S18, S45, S46): the folder is checked by the server
// before it is used (`GET /api/preflight?prefix=`), so a Windows drive, a name with spaces or a folder that cannot be
// written is refused with its reason, and nothing changes until the check passes.
import { useState } from 'react';
import { api, asAppError, unwrap, type AppError, type Schemas } from '../../shared/api';
import { copy } from '../../shared/messages';
import { StateCard, normalizePreflight } from '../../shared/system';
import { Button, Dialog, TextField } from '../../shared/ui';

export function FolderDialog({ open, onOpenChange, current, onUse }: { open: boolean; onOpenChange: (open: boolean) => void; current: string; onUse: (path: string) => void }) {
  const [value, setValue] = useState(current);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<Schemas['PreflightDoc'] | null>(null);
  const [error, setError] = useState<AppError | null>(null);

  const check = async () => {
    setChecking(true);
    setError(null);
    try {
      setResult(normalizePreflight(unwrap(await api.GET('/api/preflight', { params: { query: { prefix: value } } }))));
    } catch (e) {
      setResult(null);
      setError(asAppError(e));
    } finally {
      setChecking(false);
    }
  };

  const ok = result?.prefix.ok === true;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={copy('ui.setup.check.folder_dialog_title')}
      description={copy('ui.setup.check.folder_help')}
      actions={
        <>
          <Button onClick={() => onOpenChange(false)}>{copy('ui.action.cancel')}</Button>
          <Button variant="primary" onClick={() => onUse(value)} disabledReason={ok ? undefined : copy('ui.setup.check.folder_check_first')}>
            {copy('ui.setup.check.folder_use')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <TextField
          label={copy('ui.setup.check.folder_field')}
          value={value}
          mono
          spellCheck={false}
          onChange={(e) => {
            setValue(e.target.value);
            setResult(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void check();
            }
          }}
        />
        <Button onClick={() => void check()} loading={checking}>
          {copy('ui.setup.check.folder_check')}
        </Button>
        {error ? <p className="text-sm text-crit-text" role="alert">{error.title}</p> : null}
        {result ? (
          ok ? (
            <p className="text-sm text-ink" role="status">
              {copy('ui.setup.check.folder_ok')}
            </p>
          ) : (
            <div className="space-y-2" role="status">
              {result.prefix.problems.map((p) => (
                <StateCard key={p.id} stateId={p.code} kind="blocker" fallbackTitle={p.title} fallbackBody={p.cause} headingLevel={4} />
              ))}
            </div>
          )
        ) : null}
      </div>
    </Dialog>
  );
}
