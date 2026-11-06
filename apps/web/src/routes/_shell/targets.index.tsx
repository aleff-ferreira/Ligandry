import { createFileRoute } from '@tanstack/react-router';
import { TargetsPage } from '../../features/targets';

export const Route = createFileRoute('/_shell/targets/')({
  component: TargetsPage,
});
