import { createFileRoute } from '@tanstack/react-router';
import { NewPocketPage } from '../../features/screens-new/pocket';

export const Route = createFileRoute('/_shell/screens/new/pocket')({
  component: NewPocketPage,
});
