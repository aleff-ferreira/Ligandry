import { createFileRoute } from '@tanstack/react-router';
import { NewOverviewPage } from '../../features/screens-new/overview';

export const Route = createFileRoute('/_shell/screens/new/')({
  component: NewOverviewPage,
});
