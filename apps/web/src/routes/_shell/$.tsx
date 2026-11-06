import { createFileRoute } from '@tanstack/react-router';
import { NotFound } from '../../app';

// An address inside the shell that matches no screen (UX_SPEC 2.9): the notice renders in the page and the rail,
// the top bar and the palette keep working, so there is always a way on.
export const Route = createFileRoute('/_shell/$')({
  component: NotFound,
});
