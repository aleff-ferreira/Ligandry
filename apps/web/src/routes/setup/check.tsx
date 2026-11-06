import { createFileRoute } from '@tanstack/react-router';
import { SetupCheckPage } from '../../features/setup';

export const Route = createFileRoute('/setup/check')({
  component: SetupCheckPage,
});
