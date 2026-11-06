import { createFileRoute } from '@tanstack/react-router';
import { NewTargetPage } from '../../features/screens-new/target';

export const Route = createFileRoute('/_shell/screens/new/target')({
  component: NewTargetPage,
});
