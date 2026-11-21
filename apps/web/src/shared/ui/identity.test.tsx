import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AnimatedNumber, BrandMark, Kpi, Legend, MiniBar, Panel, Quantity, SpectrumRule } from './identity';

describe('identity primitives', () => {
  afterEach(() => document.documentElement.removeAttribute('data-motion'));

  it('Legend is a span by default and a heading on request, with the legend class', () => {
    render(
      <>
        <Legend>Engines</Legend>
        <Legend as="h2">Recent</Legend>
      </>,
    );
    expect(screen.getByText('Engines').tagName).toBe('SPAN');
    expect(screen.getByText('Engines').classList.contains('legend')).toBe(true);
    expect(screen.getByRole('heading', { name: 'Recent' }).classList.contains('legend')).toBe(true);
  });

  it('Panel renders the raised surface, or the inset well', () => {
    render(
      <>
        <Panel data-testid="a">x</Panel>
        <Panel well data-testid="b">
          y
        </Panel>
      </>,
    );
    expect(screen.getByTestId('a').classList.contains('panel')).toBe(true);
    expect(screen.getByTestId('b').classList.contains('panel-well')).toBe(true);
  });

  it('Quantity prints the number and a separate dimmed unit', () => {
    render(<Quantity value="−8.4" unit="kcal/mol" />);
    const q = screen.getByText('kcal/mol');
    expect(q.classList.contains('unit')).toBe(true);
    expect(q.parentElement?.classList.contains('quantity')).toBe(true);
    expect(q.parentElement?.textContent).toBe('−8.4kcal/mol');
  });

  it('Kpi shows legend, value, unit and note', () => {
    render(<Kpi legend="Free VRAM" value="6.8" unit="GB" note="of 8.0 GB" />);
    expect(screen.getByText('Free VRAM').classList.contains('legend')).toBe(true);
    expect(screen.getByText('6.8', { exact: false }).classList.contains('kpi')).toBe(true);
    expect(screen.getByText('GB')).toBeTruthy();
    expect(screen.getByText('of 8.0 GB')).toBeTruthy();
  });

  it('MiniBar clamps its fraction and is decorative', () => {
    const { container, rerender } = render(<MiniBar fraction={1.7} />);
    const bar = container.querySelector('.gauge-bar') as HTMLElement;
    expect(bar.style.getPropertyValue('--fill')).toBe('1');
    expect(bar.getAttribute('aria-hidden')).toBe('true');
    rerender(<MiniBar fraction={-2} />);
    expect((container.querySelector('.gauge-bar') as HTMLElement).style.getPropertyValue('--fill')).toBe('0');
    rerender(<MiniBar fraction={Number.NaN} />);
    expect((container.querySelector('.gauge-bar') as HTMLElement).style.getPropertyValue('--fill')).toBe('0');
  });

  it('the brand mark and the spectrum rule are decorative', () => {
    const { container } = render(
      <>
        <BrandMark />
        <SpectrumRule />
      </>,
    );
    expect(container.querySelector('.brand-mark')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.spectrum-rule')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('AnimatedNumber shows the formatted target at once under reduced motion', () => {
    document.documentElement.setAttribute('data-motion', 'reduce');
    const { rerender } = render(<AnimatedNumber value={10} format={(n) => `${Math.round(n)} molecules`} />);
    expect(screen.getByText('10 molecules').classList.contains('num')).toBe(true);
    rerender(<AnimatedNumber value={128} format={(n) => `${Math.round(n)} molecules`} />);
    expect(screen.getByText('128 molecules')).toBeTruthy();
  });
});
