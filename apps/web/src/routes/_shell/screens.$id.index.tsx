import { createFileRoute } from '@tanstack/react-router';
import { RunLivePage } from '../../features/run';

export const Route = createFileRoute('/_shell/screens/$id/')({
  component: RunLivePage,
});
