import { createFileRoute } from '@tanstack/react-router';
import { EnginesPage } from '../../features/engines-manager';

export const Route = createFileRoute('/_shell/engines/')({
  component: EnginesPage,
});
