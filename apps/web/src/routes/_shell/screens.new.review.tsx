import { createFileRoute } from '@tanstack/react-router';
import { NewReviewPage } from '../../features/screens-new/review';

export const Route = createFileRoute('/_shell/screens/new/review')({
  component: NewReviewPage,
});
