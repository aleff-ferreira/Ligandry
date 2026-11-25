import { createFileRoute } from '@tanstack/react-router';
import { ProtonationPage } from '../../features/protonation/ProtonationPage';
import type { Search } from '../../features/protonation/model';

export const Route = createFileRoute('/_shell/protonation')({
  validateSearch: (raw: Record<string, unknown>): Search => ({
    analysis: typeof raw.analysis === 'string' && /^[0-9a-f]{24}$/.test(raw.analysis) ? raw.analysis : undefined,
    library: typeof raw.library === 'string' && /^[0-9a-f]{12}$/.test(raw.library) ? raw.library : undefined,
    draft: typeof raw.draft === 'string' && /^[0-9a-f]{12}$/.test(raw.draft) ? raw.draft : undefined,
  }),
  component: ProtonationPage,
});
