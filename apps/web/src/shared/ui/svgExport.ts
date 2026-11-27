// Shared SVG/PNG export utilities (O10b): resolves CSS variables to light print-ready palette tokens and
// rasterizes client-side via Blob -> Image -> Canvas (2x) with zero chart-library dependencies.
import { themeColors } from '../theme';

const DEFAULT_SVG_WIDTH = 640;
const DEFAULT_SVG_HEIGHT = 360;
const DEFAULT_PNG_SCALE = 2;

/** Resolve CSS custom properties into print-ready light theme palette values for standalone SVG/PNG export. */
export function resolveSvgTokens(svgMarkup: string): string {
  const palette = themeColors.light as Record<string, string>;
  return svgMarkup.replace(/var\(--([a-z0-9-]+)\)/gi, (_match, key: string) => {
    return palette[key] ?? palette['ink-1'] ?? 'currentColor';
  });
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function measureSvg(svg: SVGSVGElement): { width: number; height: number } {
  const vb = svg.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) {
    return { width: vb.width, height: vb.height };
  }
  const rect = svg.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    return { width: Math.round(rect.width), height: Math.round(rect.height) };
  }
  return { width: DEFAULT_SVG_WIDTH, height: DEFAULT_SVG_HEIGHT };
}

function serializeResolvedSvg(svg: SVGSVGElement): { markup: string; width: number; height: number } | null {
  if (typeof XMLSerializer === 'undefined') return null;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const { width, height } = measureSvg(svg);
  if (!clone.getAttribute('xmlns')) {
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }
  if (!clone.getAttribute('width')) {
    clone.setAttribute('width', String(width));
  }
  if (!clone.getAttribute('height')) {
    clone.setAttribute('height', String(height));
  }
  const raw = new XMLSerializer().serializeToString(clone);
  return { markup: resolveSvgTokens(raw), width, height };
}

export function downloadSvgElement(svg: SVGSVGElement | null | undefined, filename: string): boolean {
  if (!svg) return false;
  const serialized = serializeResolvedSvg(svg);
  if (!serialized) return false;
  const blob = new Blob([serialized.markup], { type: 'image/svg+xml;charset=utf-8' });
  triggerDownload(blob, filename.endsWith('.svg') ? filename : `${filename}.svg`);
  return true;
}

export function downloadPngElement(
  svg: SVGSVGElement | null | undefined,
  filename: string,
  scale: number = DEFAULT_PNG_SCALE,
): boolean {
  if (!svg || typeof Image === 'undefined') return false;
  const serialized = serializeResolvedSvg(svg);
  if (!serialized) return false;
  const svgBlob = new Blob([serialized.markup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  const img = new Image();
  img.onload = () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(serialized.width * scale));
      canvas.height = Math.max(1, Math.round(serialized.height * scale));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = themeColors.light['bg-1'];
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, serialized.width, serialized.height);
        canvas.toBlob((pngBlob) => {
          if (pngBlob) {
            triggerDownload(pngBlob, filename.endsWith('.png') ? filename : `${filename}.png`);
          }
        }, 'image/png');
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
  };
  img.src = url;
  return true;
}
