import { createFileRoute } from '@tanstack/react-router';
import { CabsNewPage, type NewSearch } from '../../features/cabs';

export const Route = createFileRoute('/_shell/cabs/new')({
  validateSearch: (raw: Record<string, unknown>): NewSearch => ({
    kind: raw.kind === 'flex' || raw.kind === 'peptide' || raw.kind === 'dock' ? raw.kind : undefined,
    target: typeof raw.target === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.target) ? raw.target : undefined,
    chains: typeof raw.chains === 'string' && /^[A-Za-z0-9,]{1,64}$/.test(raw.chains) ? raw.chains : undefined,
  }),
  component: CabsNewPage,
});
