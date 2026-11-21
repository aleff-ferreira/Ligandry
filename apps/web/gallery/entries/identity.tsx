// The identity primitives of the Spectral bench look (docs/design/GUI_REDESIGN_2026-11-21.md): the brand mark, Legend,
// Panel, Quantity, Kpi, SpectrumRule, MiniBar, AnimatedNumber and the contour art. All decoration is aria-hidden; every
// number carries its unit; nothing here loops (the one live marker is `.live-dot`, shown in the Feedback group).
import { AnimatedNumber, BrandMark, ContourField, Kpi, Legend, MiniBar, Panel, Quantity, SpectrumRule } from '../../src/shared/ui';
import { formatDecimal } from '../../src/shared/lib';
import { copy } from '../../src/shared/messages';
import type { GalleryEntry } from '../registry';

export const identity: GalleryEntry[] = [
  {
    id: 'BrandMark',
    group: 'Identity',
    owner: 'W2',
    notes: 'The [o glyph in a rounded square ringed by the five-line spectrum band; decorative, the name sits beside it.',
    states: [
      {
        name: 'with-wordmark',
        node: (
          <span className="flex items-center gap-2.5">
            <BrandMark />
            <span className="wordmark">{copy('ui.app.name')}</span>
          </span>
        ),
      },
      { name: 'large', node: <BrandMark size={56} /> },
    ],
  },
  {
    id: 'Legend',
    group: 'Identity',
    owner: 'W2',
    notes: 'Mono capitals in the quiet ink. A unit inside a legend is never capitalised (nM is not NM).',
    states: [
      { name: 'default', node: <Legend>{copy('ui.home.engines')}</Legend> },
      { name: 'heading', node: <Legend as="h2">{copy('ui.home.recent')}</Legend> },
      {
        name: 'with-unit',
        node: (
          <Legend>
            {copy('ui.home.drafts')} <Quantity value="" unit="nM" />
          </Legend>
        ),
      },
    ],
  },
  {
    id: 'Panel',
    group: 'Identity',
    owner: 'W2',
    notes: 'A raised surface with the hairline, the top sheen and the soft drop; the well is the inset variant; the reticle marks a stage.',
    states: [
      { name: 'raised', node: <Panel className="p-5">{copy('ui.home.no_screens')}</Panel> },
      { name: 'well', node: <Panel well className="p-5">{copy('ui.home.no_screens')}</Panel> },
      { name: 'reticle', node: <Panel className="reticle h-28 p-5">{copy('ui.home.no_screens')}</Panel> },
    ],
  },
  {
    id: 'Quantity',
    group: 'Identity',
    owner: 'W2',
    notes: 'Tabular figures, the unit dimmed and never wrapped; the minus sign is U+2212.',
    states: [
      { name: 'score', node: <Quantity value="−8.4" unit="kcal/mol" /> },
      { name: 'ki', node: <Quantity value="≈ 696.2" unit="nM" /> },
      { name: 'narrow', node: <div className="w-20 border border-line p-1 text-sm"><Quantity value="1619.0" unit="nM" /></div> },
    ],
  },
  {
    id: 'Kpi',
    group: 'Identity',
    owner: 'W2',
    notes: 'A legend over a display numeral with its unit and one quiet line; the instrument of the dashboards.',
    states: [
      { name: 'with-unit', node: <Kpi legend={copy('ui.home.this_computer')} value="6.8" unit="GB" note="of 8.0 GB" /> },
      { name: 'count', node: <Kpi legend={copy('ui.home.recent')} value="128" /> },
    ],
  },
  {
    id: 'SpectrumRule',
    group: 'Identity',
    owner: 'W2',
    notes: 'The five-line brand band as a 2 px rule. A signature, never data; in forced colours it is plain ink.',
    states: [{ name: 'default', node: <SpectrumRule className="w-40" /> }],
  },
  {
    id: 'MiniBar',
    group: 'Identity',
    owner: 'W2',
    notes: 'A 36 px gauge for a fraction of a whole; the words beside it say the same thing.',
    states: [
      { name: 'empty', node: <span className="flex items-center gap-2 text-sm"><MiniBar fraction={0} /><span className="num">0 %</span></span> },
      { name: 'part', node: <span className="flex items-center gap-2 text-sm"><MiniBar fraction={0.42} /><span className="num">42 %</span></span> },
      { name: 'full', node: <span className="flex items-center gap-2 text-sm"><MiniBar fraction={1} /><span className="num">100 %</span></span> },
    ],
  },
  {
    id: 'AnimatedNumber',
    group: 'Identity',
    owner: 'W2',
    notes: 'Glides to its new value (at most 400 ms) and is washed once; the final value at once under reduced motion.',
    states: [
      { name: 'count', node: <AnimatedNumber value={128} format={(n) => `${Math.round(n)}`} className="text-xl" /> },
      { name: 'energy', node: <AnimatedNumber value={-8.4} format={(n) => formatDecimal(n, 1)} className="text-xl" /> },
    ],
  },
  {
    id: 'ContourField',
    group: 'Identity',
    owner: 'W2',
    notes: 'The contour art of the Home hero: seeded iso-lines of an invented landscape. Decoration only (aria-hidden); the lines fade in once.',
    states: [{ name: 'default', node: <div className="relative h-40 w-full max-w-xl overflow-hidden rounded-2 border border-line text-ink-3"><ContourField className="absolute inset-0 h-full w-full" /></div> }],
  },
];
