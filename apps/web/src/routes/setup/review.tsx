import { createFileRoute } from '@tanstack/react-router';
import { SetupReviewPage } from '../../features/setup';

export const Route = createFileRoute('/setup/review')({
  component: SetupReviewPage,
});
