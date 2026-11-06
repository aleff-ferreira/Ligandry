import { createFileRoute } from '@tanstack/react-router';
import { ReceiptsPage } from '../../features/record';

export const Route = createFileRoute('/_shell/screens/$id/receipts')({
  component: ReceiptsPage,
});
