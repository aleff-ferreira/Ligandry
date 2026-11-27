import { createFileRoute } from '@tanstack/react-router';
import { CampaignsListPage } from '../../features/campaigns';

export const Route = createFileRoute('/_shell/campaigns/')({
  component: CampaignsListPage,
});
