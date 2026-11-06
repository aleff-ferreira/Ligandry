import { createFileRoute } from '@tanstack/react-router';
import { MoleculePage } from '../../features/molecule';

export const Route = createFileRoute('/_shell/screens/$id/results/$ligand')({
  component: MoleculePage,
});
