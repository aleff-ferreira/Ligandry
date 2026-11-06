import { createFileRoute } from '@tanstack/react-router';
import { RunProblemsPage } from '../../features/run';

export const Route = createFileRoute('/_shell/screens/$id/problems')({
  component: RunProblemsPage,
});
