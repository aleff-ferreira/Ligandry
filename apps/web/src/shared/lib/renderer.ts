// What the browser says it is drawing with. A page can only know a renderer by name (the WEBGL_debug_renderer_info
// extension), and a browser may hide it; so "software" is claimed only from a name that says so, never from a guess.
// The viewer, the Doctor and the tier of the interface's surfaces (shell/effects.ts) all read the name here, and nowhere else.

export interface RendererInfo {
  /** The unmasked renderer string (`ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 ...)`), or empty when the browser does not say. */
  renderer: string;
  vendor: string;
  /** The renderer's name says it is a software rasteriser. */
  software: boolean;
}

// SwiftShader (Chrome's), llvmpipe and softpipe (Mesa), WARP and Basic Render (Windows), and any name with "software" in it.
const SOFTWARE = /swiftshader|llvmpipe|softpipe|lavapipe|microsoft basic render|\bwarp\b|software/i;
// What a browser returns when it masks the renderer: no information, so no claim.
const MASKED = /^(webkit webgl|mozilla|webgl)$/i;

export function isSoftwareRenderer(name: string): boolean {
  return SOFTWARE.test(name);
}

const UNMASKED_VENDOR = 0x9245;
const UNMASKED_RENDERER = 0x9246;

/** The two calls a context needs to answer: a test can hand over any object that has them. */
export interface RendererSource {
  getExtension(name: string): unknown;
  getParameter(pname: number): unknown;
}

/** Reads the renderer from a context. */
export function readRendererInfo(gl: RendererSource): RendererInfo {
  let renderer = '';
  let vendor = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL?: number; UNMASKED_VENDOR_WEBGL?: number } | null;
    if (ext) {
      renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL ?? UNMASKED_RENDERER) ?? '');
      vendor = String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL ?? UNMASKED_VENDOR) ?? '');
    }
  } catch {
    // A browser that throws here has told us nothing.
  }
  if (MASKED.test(renderer.trim())) renderer = '';
  return { renderer: renderer.trim(), vendor: vendor.trim(), software: isSoftwareRenderer(renderer) };
}
