import { createFileRoute } from '@tanstack/react-router';
import { CabsStudyPage } from '../../features/cabs';

export const Route = createFileRoute('/_shell/cabs/$studyId')({
  validateSearch: (raw: Record<string, unknown>): { tab?: string } => ({ tab: typeof raw.tab === 'string' ? raw.tab : undefined }),
  component: CabsStudyPage,
});
