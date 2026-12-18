import { createFileRoute, lazyRouteComponent } from '@tanstack/react-router';
import { NotFound } from '../../app';
import { HOSTED } from '../../shared/lib';

// Hosted builds only, and only an operator sees anything on it (the page asks the gateway who is signed in). The import is inside the flag's branch, so a local build has no code of it.
export const Route = createFileRoute('/_shell/operator')({
  component: HOSTED ? lazyRouteComponent(() => import('../../features/hosted'), 'OperatorPage') : NotFound,
});
