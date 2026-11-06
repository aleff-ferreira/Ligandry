// The shell layout (UX_SPEC 2.2): every route except SETUP.* renders inside the rail, top bar, margin rail or
// Inspector, Status Strip and run banner. A pathless layout route, so the URLs stay the ones of 2.3.
import { Outlet, createFileRoute } from '@tanstack/react-router';
import { ShellFrame } from '../app';

export const Route = createFileRoute('/_shell')({
  component: () => (
    <ShellFrame>
      <Outlet />
    </ShellFrame>
  ),
});
