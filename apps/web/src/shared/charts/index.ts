// Public surface of shared/charts (UX_SPEC 6.3, 8.10, 10.3: token-styled SVG charts with mandatory table twins).
export { ChartFrame, type ChartFrameProps } from './ChartFrame';
export { EnrichmentCurve, type EnrichmentCurvePoint, type EnrichmentCurveProps, type EnrichmentData } from './EnrichmentCurve';
export { RankComparisonChart, type RankComparisonChartProps, type RankComparisonPoint } from './RankComparisonChart';
export { RunPipelineStrip, type RunPipelineStageInput } from './RunPipelineStrip';
export { ScoreHistogram, type ScoreHistogramProps } from './ScoreHistogram';
export { ScoreLandscape, type LandscapeSeries, type ScoreLandscapeProps } from './ScoreLandscape';
export { EngineMarker, engineStyle, markerPath } from './markers';
export { parseAggregates, resultAggregatesQuery, type AggregatesDoc, type AgreementDoc, type DistributionDoc, type MatrixDoc, type NamedPoint, type OverlapDoc, type SizeDoc } from './aggregates';
export { seriesFromStarts, type Direction } from './landscapeModel';
export { Scatter, type ScatterProps, type AxisSpec } from './Scatter';
export { ScatterChart, type ScatterChartProps } from './ScatterChart';
export type { ScatterPoint } from './scatterModel';
export { EngineAgreement, divergingStep, hasEngineAgreement, type EngineAgreementProps } from './EngineAgreement';
export { Sparkline, sparkPath, type SparklineProps } from './Sparkline';
export { Funnel, funnelLayers, type FunnelCounts } from './Funnel';
export { linearScale, niceCeil, niceStep, niceTicks, stepDecimals } from './scales';
export { useElementSize } from './useElementSize';
