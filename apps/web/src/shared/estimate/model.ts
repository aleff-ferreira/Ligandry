// What an estimate document (ligandry/estimate.py, API_CONTRACT 8.18) says, as numbers the card draws. Pure: no copy, no React.
import { formatDecimal } from '../lib';
import type { EstimateEvidence, EstimateStage, JobEstimateDoc } from '../api';

/** One segment of the stage bar: its share of the typical time, 0 to 1, and its position in the order the stages run. */
export interface StageSlice {
  stage: EstimateStage;
  share: number;
  order: number;
}

export function isEstimate(value: unknown): value is JobEstimateDoc {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Partial<JobEstimateDoc>;
  return typeof v.title === 'string' && typeof v.seconds === 'object' && v.seconds !== null && typeof v.seconds.typical === 'number' && Array.isArray(v.stages);
}

/** The stages with a share of the total each, in the order they run. Stages of no length are kept (they are still steps) with a share of zero. */
export function stageSlices(stages: readonly EstimateStage[]): StageSlice[] {
  const total = stages.reduce((sum, s) => sum + Math.max(0, s.seconds), 0);
  return stages.map((stage, order) => ({ stage, share: total > 0 ? Math.max(0, stage.seconds) / total : 0, order }));
}

/** How dark the segment of the stage at `order` of `count` is: the first stage is the darkest, the last the lightest, never lighter than a third. */
export function sliceOpacity(order: number, count: number): number {
  if (count <= 1) return 1;
  return 1 - (order / (count - 1)) * 0.68;
}

/** Where `value` sits on a bar that runs from 0 to `max`, as a percentage of its width. */
export function percentAlong(value: number, max: number): number {
  if (!(max > 0)) return 0;
  return Math.min(100, Math.max(0, (value / max) * 100));
}

/** The end of the bar: a little past the slow end, so the slow end is not the edge. */
export function barEnd(seconds: JobEstimateDoc['seconds']): number {
  return Math.max(seconds.high, seconds.typical, 1) * 1.08;
}

export function gpuNeeded(estimate: JobEstimateDoc): boolean {
  return Boolean(estimate.hardware?.gpu?.needed);
}

export const EVIDENCE_ORDER: readonly EstimateEvidence[] = ['measured', 'calibrated', 'estimated'];

/** The smallest sum the card prints as itself: below it the card says so, because `0.00 BRL` reads as free and a priced job is not free. */
const CENT = 0.01;

/** Keep a positive estimate visibly distinct from a zero-hour stage. */
export function hoursText(hours: number): string {
  return hours > 0 && hours < 0.01 ? '< ' + formatDecimal(0.01, 2) : formatDecimal(hours, 2);
}

/** `21.35 BRL`; `less than 0.01 BRL` for a sum under a cent that is not zero. */
export function moneyText(money: { amount: number; currency?: string | null }): string {
  const currency = money.currency ? ` ${money.currency}` : '';
  return money.amount > 0 && money.amount < CENT ? `< ${formatDecimal(CENT, 2)}${currency}` : `${formatDecimal(money.amount, 2)}${currency}`;
}
