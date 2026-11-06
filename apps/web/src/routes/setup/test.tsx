import { createFileRoute } from '@tanstack/react-router';
import { SetupTestPage } from '../../features/setup';

export const Route = createFileRoute('/setup/test')({
  component: SetupTestPage,
});
