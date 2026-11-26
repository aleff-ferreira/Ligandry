import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import * as ui from '../ui';
import { ChartFrame } from './ChartFrame';

describe('ChartFrame export actions', () => {
  it('renders SVG and PNG download buttons in chart view, wires export helpers, and hides them in table view', () => {
    const svgSpy = vi.spyOn(ui, 'downloadSvgElement').mockImplementation(() => true);
    const pngSpy = vi.spyOn(ui, 'downloadPngElement').mockImplementation(() => true);

    render(
      <ui.TooltipProvider>
        <ChartFrame
          title="Score Distribution"
          summary="Docking score histogram."
          exportName="scores-dist"
          table={
            <table>
              <tbody>
                <tr>
                  <td>-8.4</td>
                </tr>
              </tbody>
            </table>
          }
        >
          <svg width="200" height="100">
            <rect width="100" height="40" />
          </svg>
        </ChartFrame>
      </ui.TooltipProvider>,
    );

    const svgBtn = screen.getByRole('button', { name: 'Download Score Distribution as SVG' });
    const pngBtn = screen.getByRole('button', { name: 'Download Score Distribution as PNG' });
    fireEvent.click(svgBtn);
    expect(svgSpy).toHaveBeenCalledWith(expect.any(SVGSVGElement), 'scores-dist.svg');

    fireEvent.click(pngBtn);
    expect(pngSpy).toHaveBeenCalledWith(expect.any(SVGSVGElement), 'scores-dist.png');

    fireEvent.click(screen.getByRole('radio', { name: 'Table' }));
    expect(screen.queryByRole('button', { name: 'Download Score Distribution as SVG' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Download Score Distribution as PNG' })).toBeNull();

    svgSpy.mockRestore();
    pngSpy.mockRestore();
  });
});
