import { createFileRoute } from '@tanstack/react-router';
import { SetupInstallPage } from '../../features/setup';

export const Route = createFileRoute('/setup/install/$installId')({
  component: SetupInstallPage,
});
