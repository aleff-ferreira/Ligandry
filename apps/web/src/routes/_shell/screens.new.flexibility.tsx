import { createFileRoute } from '@tanstack/react-router';
import { FlexibilityPage } from '../../features/flexibility';

export const Route = createFileRoute('/_shell/screens/new/flexibility')({
  component: FlexibilityPage,
});
