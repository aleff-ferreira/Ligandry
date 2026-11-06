import { createFileRoute } from '@tanstack/react-router';
import { ExamplesPage } from '../../features/examples';

export const Route = createFileRoute('/_shell/examples')({
  component: ExamplesPage,
});
