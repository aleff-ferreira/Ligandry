// The shell layout (UX_SPEC 2.2): every route except SETUP.* renders inside the rail, top bar, margin rail or
// Inspector, Status Strip and run banner. A pathless layout route, so the URLs stay the ones of 2.3.
import { Outlet, createFileRoute } from '@tanstack/react-router';
import { Suspense, lazy } from 'react';
import { ShellFrame } from '../app';
import { HOSTED } from '../shared/lib';

// On the hosted workstation the gateway says who is signed in, and the rail follows; a local build has none of it (the flag is a literal, so this is `null` there).
const HostedSession = HOSTED ? lazy(() => import('../features/hosted').then((m) => ({ default: m.HostedSession }))) : null;

export const Route = createFileRoute('/_shell')({
  component: () => (
    <ShellFrame>
      {HostedSession ? (
        <Suspense fallback={null}>
          <HostedSession />
        </Suspense>
      ) : null}
      <Outlet />
    </ShellFrame>
  ),
});
