import { probeSurface, type ProbeInput, type ProbeMesh } from './probe-surface';

export type ProbeResponse = { fraction: number } | { mesh: ProbeMesh | null };

// Only a structured clone of the two numeric columns crosses the thread
// boundary. Never detach positions used by the picker, the scene or an export.
self.onmessage = (event: MessageEvent<ProbeInput>) => {
  let last = 0;
  const mesh = probeSurface(event.data, (fraction) => {
    if (fraction - last >= 0.04 && fraction < 1) {
      last = fraction;
      self.postMessage({ fraction } satisfies ProbeResponse);
    }
  });
  self.postMessage({ mesh } satisfies ProbeResponse, { transfer: mesh ? [mesh.vertices.buffer, mesh.indices.buffer, mesh.rows.buffer, mesh.depth.data.buffer] : [] });
};
