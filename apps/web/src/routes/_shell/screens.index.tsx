import { createFileRoute } from '@tanstack/react-router';
import { ScreensPage } from '../../features/screens-list';

export const Route = createFileRoute('/_shell/screens/')({
  component: ScreensPage,
});
