import { createFileRoute } from '@tanstack/react-router';
import { PoseRescorePage, type RescoreSearch } from '../../features/rescore';

export const Route = createFileRoute('/_shell/screens/$id/rescore')({
  validateSearch: (raw: Record<string, unknown>): RescoreSearch => ({
    ligand: typeof raw.ligand === 'string' ? raw.ligand : undefined,
    engine: typeof raw.engine === 'string' ? raw.engine : undefined,
    pose: typeof raw.pose === 'number' ? raw.pose : typeof raw.pose === 'string' && /^\d+$/.test(raw.pose) ? Number(raw.pose) : undefined,
  }),
  component: function ScreenRescoreRoute() {
    const search = Route.useSearch();
    return <PoseRescorePage search={search} />;
  },
});
