import { createFileRoute } from '@tanstack/react-router';
import { CampaignDetailPage } from '../../features/campaigns';

export const Route = createFileRoute('/_shell/campaigns/$id')({
  component: CampaignDetailPage,
});
