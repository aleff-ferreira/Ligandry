import { createFileRoute } from '@tanstack/react-router';
import { ExportPage } from '../../features/export';

export const Route = createFileRoute('/_shell/screens/$id/export')({
  component: ExportPage,
});
