// What the screen would take, asked of the server before Start is pressed (`POST /api/runs/estimate`): the same card the CABS review and the operator read. The server runs
// the checks of Start and starts nothing, so a refusal here is the refusal Start would give, and it is shown the same way.
import { useQuery } from '@tanstack/react-query';
import { asAppError, estimateRun, keys } from '../../../shared/api';
import { EstimateCard } from '../../../shared/estimate';
import { copy } from '../../../shared/messages';
import { ErrorPanel, Skeleton } from '../../../shared/ui';

export function ReviewEstimate({ planId, enabled }: { planId: string | null; enabled: boolean }) {
  const estimate = useQuery({
    queryKey: keys.runEstimate(planId ?? ''),
    queryFn: ({ signal }) => estimateRun({ plan_id: planId as string }, signal),
    enabled: enabled && planId !== null,
    retry: false,
    staleTime: 30_000,
  });
  if (!enabled || planId === null) return null;
  if (estimate.isPending) return <Skeleton lines={4} label={copy('plan.review.estimating')} />;
  if (estimate.error) return <ErrorPanel error={asAppError(estimate.error)} alert />;
  return <EstimateCard estimate={estimate.data} heading={copy('plan.review.estimate_heading')} data-review-estimate="" />;
}
