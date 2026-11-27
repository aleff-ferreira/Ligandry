import { createFileRoute } from '@tanstack/react-router';
import { CampaignNewPage } from '../../features/campaigns';

export const Route = createFileRoute('/_shell/campaigns/new')({
  component: CampaignNewPage,
});
