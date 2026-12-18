import { createFileRoute } from '@tanstack/react-router';
import { CabsStudioPage } from '../../features/cabs';

export const Route = createFileRoute('/_shell/cabs/')({
  component: CabsStudioPage,
});
