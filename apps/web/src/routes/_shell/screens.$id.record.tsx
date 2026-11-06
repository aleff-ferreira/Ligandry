import { createFileRoute } from '@tanstack/react-router';
import { RecordPage } from '../../features/record';

export const Route = createFileRoute('/_shell/screens/$id/record')({
  component: RecordPage,
});
