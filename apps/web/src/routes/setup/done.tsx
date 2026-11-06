import { createFileRoute } from '@tanstack/react-router';
import { SetupDonePage } from '../../features/setup';

export const Route = createFileRoute('/setup/done')({
  component: SetupDonePage,
});
