import { createFileRoute } from '@tanstack/react-router';
import { NewEnginesPage } from '../../features/screens-new/engines';

export const Route = createFileRoute('/_shell/screens/new/engines')({
  component: NewEnginesPage,
});
