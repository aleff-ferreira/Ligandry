import { createFileRoute } from '@tanstack/react-router';
import { TargetDetailPage } from '../../features/targets';

export const Route = createFileRoute('/_shell/targets/$id')({
  component: TargetDetailPage,
});
