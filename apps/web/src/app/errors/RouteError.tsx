// Route error boundary and not-found (UX_SPEC 2.9): `Something broke in this view. Your work is saved.` with Reload,
// Copy details and Open Doctor; stack traces stay in the console. Also the not-signed-in page and the server-down banner.
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import { API_ORIGIN, AppError, asAppError } from '../../shared/api';
import { copy } from '../../shared/messages';
import { Banner, Button, CodeBlock, ErrorPanel } from '../../shared/ui';

export function RouteError({ error, reset }: { error: unknown; reset?: () => void }) {
  const router = useRouter();
  const navigate = useNavigate();
  const appError = error instanceof AppError ? error : asAppError(error);
  const internal = new AppError({
    code: appError.code === 'UNKNOWN' ? 'E_INTERNAL' : appError.code,
    status: appError.status,
    severity: appError.severity,
    title: copy('ui.error.boundary_title'),
    cause: appError.title === copy('ui.error.boundary_title') ? appError.cause_text : appError.title,
    effect: appError.effect ?? copy('errors.E_INTERNAL.effect'),
    todo: appError.todo ?? copy('errors.E_INTERNAL.todo'),
    raw: appError.raw,
    id: appError.id,
    fixes: appError.fixes,
  });
  useEffect(() => {
    console.error('[route error]', error);
  }, [error]);
  return (
    <div className="content-gutter mx-auto max-w-[var(--layout-wizard-column)] py-8">
      <ErrorPanel
        error={internal}
        alert
        actions={
          <>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                reset?.();
                void router.invalidate();
              }}
            >
              {copy('ui.error.reload')}
            </Button>
            <Button size="sm" onClick={() => void navigate({ to: '/doctor' })}>
              {copy('ui.action.open_doctor')}
            </Button>
          </>
        }
      />
    </div>
  );
}

export function NotFound() {
  const navigate = useNavigate();
  return (
    <div className="content-gutter mx-auto max-w-[var(--layout-wizard-column)] py-8">
      <Banner
        kind="info"
        title={copy('ui.error.not_found_title')}
        actions={
          <Button size="sm" onClick={() => void navigate({ to: '/' })}>
            {copy('ui.action.go_home')}
          </Button>
        }
      >
        {copy('ui.error.not_found_body')}
      </Banner>
    </div>
  );
}

/** The whole page when the browser has no session (2.9, SEC-6). */
export function NotSignedIn() {
  useEffect(() => {
    let active = true;
    let checking = false;
    async function recheck() {
      if (checking || document.visibilityState === 'hidden') return;
      checking = true;
      try {
        const response = await fetch(API_ORIGIN + '/api/session', { cache: 'no-store' });
        if (response.ok && (await response.json()).signed_in === true && active) {
          window.location.reload();
        }
      } catch {
        // Another focus event can retry when the local server is available again.
      } finally {
        checking = false;
      }
    }
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      active = false;
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, []);
  return (
    <main className="content-gutter mx-auto flex min-h-full max-w-[var(--layout-wizard-column)] flex-col justify-center gap-4 py-16" data-state="not-signed-in">
      <h1 className="page-title">{copy('ui.state.not_signed_in')}</h1>
      <p className="text-ink-2">{copy('ui.state.not_signed_in_body')}</p>
      <CodeBlock lines={[copy('ui.state.server_down_command')]} />
    </main>
  );
}

/** The top banner while the server is unreachable (2.9); the open page keeps its draft. */
export function ServerDownBanner({ reconnected }: { reconnected: boolean }) {
  if (reconnected)
    return (
      <output className="block border-b border-line bg-surface-2 px-[var(--gutter)] py-1 text-sm text-ink">
        {copy('ui.state.reconnected')}
      </output>
    );
  return (
    <div role="alert" className="border-b border-line-2 bg-surface-2 px-[var(--gutter)] py-2" data-state="server-down">
      <p className="font-[500] text-ink">{copy('ui.state.server_down')}</p>
      <p className="text-sm text-ink-2">
        {copy('ui.state.server_down_hint')} <code className="mono">{copy('ui.state.server_down_command')}</code>. {copy('ui.state.server_down_keep')}
      </p>
    </div>
  );
}
