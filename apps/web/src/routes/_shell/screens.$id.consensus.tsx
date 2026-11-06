import { createFileRoute } from '@tanstack/react-router';
import { ConsensusPage } from '../../features/consensus';

export const Route = createFileRoute('/_shell/screens/$id/consensus')({
  component: ConsensusPage,
});
