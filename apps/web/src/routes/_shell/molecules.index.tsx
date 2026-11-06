import { createFileRoute } from '@tanstack/react-router';
import { MoleculeSetsPage } from '../../features/molecule-sets';

export const Route = createFileRoute('/_shell/molecules/')({
  component: MoleculeSetsPage,
});
