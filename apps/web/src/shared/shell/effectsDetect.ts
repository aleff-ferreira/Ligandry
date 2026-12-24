// Whether this browser paints in software, by the name its WebGL renderer gives (the same reading the viewer and the Doctor use).
import { readRendererInfo, type RendererSource } from '../lib';

type Context = RendererSource & { getExtension(name: string): unknown };

function ownContext(): Context | null {
  const canvas = document.createElement('canvas');
  return (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as Context | null;
}

/** True when the renderer says it is a software rasteriser, false when it names a GPU, null when there is no context or the name is hidden. */
export function paintsInSoftware(makeContext: () => Context | null = ownContext): boolean | null {
  const gl = makeContext();
  if (!gl) return null;
  const info = readRendererInfo(gl);
  // A context asked for only to read a name is given back at once.
  try {
    (gl.getExtension('WEBGL_lose_context') as { loseContext(): void } | null)?.loseContext();
  } catch {
    // It was a probe; nothing depends on its going.
  }
  return info.renderer === '' ? null : info.software;
}
