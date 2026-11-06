import { createFileRoute } from '@tanstack/react-router';
import { EngineDetailPage } from '../../features/engines-manager';

export const Route = createFileRoute('/_shell/engines/$id')({
  component: EngineDetailPage,
});
