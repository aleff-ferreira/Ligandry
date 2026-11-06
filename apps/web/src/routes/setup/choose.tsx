import { createFileRoute } from '@tanstack/react-router';
import { SetupChoosePage } from '../../features/setup';

export const Route = createFileRoute('/setup/choose')({
  component: SetupChoosePage,
});
