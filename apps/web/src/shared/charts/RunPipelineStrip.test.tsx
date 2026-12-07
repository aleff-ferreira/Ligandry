// The proportional bar under the run page's pipeline strip (F240): every segment is drawn with a token that exists, none is engine-blue (blue belongs
// to AutoDock-GPU, 8.2 rule 4), a failed molecule is more than a colour (a hatch and a word), and the words come from the catalogue.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RunPipelineStrip } from './RunPipelineStrip';

const funnel = { input: 10, prepared: 9, docked: 3, failed: 4, skipped: 1 };
const bar = () => document.querySelector('[data-funnel-bar]') as HTMLElement;
const segment = (name: string) => bar().querySelector(`[data-funnel-segment="${name}"]`) as HTMLElement | null;

describe('the funnel bar of the pipeline strip', () => {
  it('draws docked, skipped and failed molecules in proportion to the input, and what is left as the empty track', () => {
    render(<RunPipelineStrip status="running" stage="docking" funnel={funnel} />);
    expect(segment('docked')?.style.width).toBe('30%');
    expect(segment('skipped')?.style.width).toBe('10%');
    expect(segment('failed')?.style.width).toBe('40%');
    expect(segment('waiting')?.style.width).toBe('20%');
  });

  it('draws failed molecules in the failure colour, which exists (the old --danger did not, and the segment was transparent), and not only in colour', () => {
    render(<RunPipelineStrip status="running" stage="docking" funnel={funnel} />);
    const failed = segment('failed') as HTMLElement;
    expect(failed.className).toContain('bg-crit');
    expect(failed.getAttribute('style') ?? '').not.toContain('--danger');
    expect(failed.style.backgroundImage).toContain('repeating-linear-gradient');
  });

  it('does not use the AutoDock-GPU colour for molecules docked by any engine', () => {
    render(<RunPipelineStrip status="running" stage="docking" funnel={funnel} />);
    const docked = segment('docked') as HTMLElement;
    expect(docked.className).not.toContain('eng-ad');
    expect(docked.getAttribute('style') ?? '').not.toContain('eng-ad');
  });

  it('names each segment from the catalogue, with its count, on hover and in a legend that does not depend on colour', () => {
    render(<RunPipelineStrip status="running" stage="docking" funnel={funnel} />);
    expect(segment('docked')?.getAttribute('title')).toBe('Docked: 3');
    expect(segment('failed')?.getAttribute('title')).toBe('Failed: 4');
    expect(segment('skipped')?.getAttribute('title')).toBe('Skipped: 1');
    expect(segment('waiting')?.getAttribute('title')).toBe('Waiting: 2');
    const legend = bar().querySelector('[data-funnel-legend]') as HTMLElement;
    for (const word of ['Docked', 'Failed', 'Skipped', 'Waiting']) expect(legend.textContent).toContain(word);
  });

  it('draws no segment for a count of zero and no bar for an empty input', () => {
    const { rerender } = render(<RunPipelineStrip status="running" stage="docking" funnel={{ input: 5, prepared: 5, docked: 5, failed: 0, skipped: 0 }} />);
    expect(segment('failed')).toBeNull();
    expect(segment('skipped')).toBeNull();
    expect(segment('waiting')).toBeNull();
    rerender(<RunPipelineStrip status="queued" funnel={{ input: 0, prepared: 0, docked: 0, failed: 0, skipped: 0 }} />);
    expect(document.querySelector('[data-funnel-bar]')).toBeNull();
    expect(screen.getByRole('region', { name: 'Screen stages' })).not.toBeNull();
  });
});
