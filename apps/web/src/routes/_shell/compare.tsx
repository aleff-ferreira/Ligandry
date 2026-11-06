import { createFileRoute } from '@tanstack/react-router';
import { ComparePage } from '../../features/compare';

export const Route = createFileRoute('/_shell/compare')({
  component: ComparePage,
});
