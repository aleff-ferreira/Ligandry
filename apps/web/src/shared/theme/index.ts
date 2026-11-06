// The public surface of the theme tokens (UX_SPEC 10.3: nothing imports `theme/tokens` directly).
// tokens.ts is generated from tokens/tokens.json; these constants exist for ECharts and Mol*, which cannot read CSS
// custom properties. Components take their colours from the Tailwind classes of 8.14, never from here.
export {
  themeColors,
  divergingRamp,
  engines,
  engineOrder,
  statusShapes,
  space,
  radius,
  type as typeScale,
  font,
  motion as motionTokens,
  zIndex,
  layout,
  density,
  chart,
  tokensVersion,
  type ThemeName,
  type EngineId,
} from './tokens';
