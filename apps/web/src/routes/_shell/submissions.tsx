import { createFileRoute, lazyRouteComponent } from '@tanstack/react-router';
import { NotFound } from '../../app';
import { HOSTED } from '../../shared/lib';

// Hosted builds only: a local build has no submissions, so the address is the not-found page and the page's code is not in the bundle (the import is inside the flag's branch).
export const Route = createFileRoute('/_shell/submissions')({
  component: HOSTED ? lazyRouteComponent(() => import('../../features/hosted'), 'SubmissionsPage') : NotFound,
});
