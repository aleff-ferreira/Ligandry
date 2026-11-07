// Tests for ViewerShell: honest WebGL 2 fallback (UX_SPEC 4.2), PDB coordinate parsing, and keyboard box nudging
// with screen-reader announcements (AC-NEW.POCKET-03).
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ViewerShell, nudgeBox, parseStructureText } from './index';

const SAMPLE_PDB = [
  'ATOM      1  CA  ALA A   1      10.000  12.000  14.000  1.00 20.00           C',
  'ATOM      2  CA  GLY A   2      13.800  12.200  14.100  1.00 20.00           C',
  'HETATM    3  C1  FAD A 500      15.000  15.000  15.000  1.00 20.00           C',
].join('\n');

describe('parseStructureText', () => {
  it('extracts protein C-alpha chains and non-water hetero atoms', () => {
    const parsed = parseStructureText(SAMPLE_PDB);
    expect(parsed.chainCount).toBe(1);
    expect(parsed.atomCount).toBe(3);
    expect(parsed.hetero).toHaveLength(1);
  });
});

describe('nudgeBox', () => {
  it('moves centre or grows a face handle while respecting cube lock', () => {
    const start = { center: [10, 20, 30] as [number, number, number], size: [24, 24, 24] as [number, number, number] };
    expect(nudgeBox(start, 'centre', 0, 0.5)).toEqual({ center: [10.5, 20, 30], size: [24, 24, 24] });
    expect(nudgeBox(start, 'px', 0, 2, true)).toEqual({ center: [11, 20, 30], size: [26, 26, 26] });
  });
});

describe('ViewerShell', () => {
  it('renders the honest WebGL 2 fallback sentence when WebGL 2 is unavailable and still allows keyboard box nudging', async () => {
    const user = userEvent.setup();
    const onBoxChange = vi.fn();
    render(
      <ViewerShell
        webgl2Available={false}
        structureText={SAMPLE_PDB}
        box={{ center: [58.99, 58.47, 49.19], size: [30, 26.25, 26.25] }}
        spacing={0.375}
        onBoxChange={onBoxChange}
      />,
    );
    expect(screen.getByText(/3D view needs WebGL 2/)).toBeTruthy();
    const handle = screen.getByRole('button', { name: 'Centre' });
    handle.focus();
    await user.keyboard('{ArrowRight}');
    expect(onBoxChange).toHaveBeenCalledWith({
      center: [59.49, 58.47, 49.19],
      size: [30, 26.25, 26.25],
    });
  });

  it('renders the interactive SVG projection when WebGL 2 is available', () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={{ center: [12, 12, 14], size: [20, 20, 20] }} />);
    expect(screen.getByRole('img', { name: '3D structure view' })).toBeTruthy();
  });
});
