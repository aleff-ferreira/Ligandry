import { createFileRoute } from '@tanstack/react-router';
import { MoleculeSetDetailPage } from '../../features/molecule-sets';

export const Route = createFileRoute('/_shell/molecules/$id')({
  component: MoleculeSetDetailPage,
});
