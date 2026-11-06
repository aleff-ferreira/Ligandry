import { createFileRoute } from '@tanstack/react-router';
import { NewMoleculesPage } from '../../features/screens-new/molecules';

export const Route = createFileRoute('/_shell/screens/new/molecules')({
  component: NewMoleculesPage,
});
