// Loaded only for a completed probe. The normal viewer path pays for
// neither the extra shaders nor a triangle intersection routine.
import type { Ray } from './camera';
import type { ProbeMesh } from './probe-surface';

const probeVertex = (slot: number) => `
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
out vec3 vNormal;
out vec3 vColor;
out float vAlpha;
out float vDepth;
out float vTangent;
void main() {
  vec4 p = uView * vec4(aPosition, 1.0);
  vNormal = mat3(uView) * aNormal;
  vColor = uPalette[${slot}];
  vTangent = dot(vNormal,p.xyz);
  vDepth = -p.z;
  vAlpha = uLayerAlpha[0];
  gl_Position = uProj * p;
}
`;

const PROBE_FRAG = `
in vec3 vNormal;
in vec3 vColor;
in float vAlpha;
in float vDepth;
in float vTangent;
uniform bool uForced;
layout(location = 0) out vec4 outColor;
void main() {
  vec3 rayDir = vec3((2.0 * gl_FragCoord.xy / uViewport - 1.0) / vec2(uProj[0][0], uProj[1][1]), -1.0);
  float slope = dot(vNormal,rayDir);
  float sag = 0.5 * (vTangent-vDepth*slope);
  float shift = clamp(sag*sign(slope)/max(0.16,abs(slope)), -0.16, 0.16);
  float depth = vDepth + shift * smoothstep(0.04,0.26,abs(slope));
  float alpha = vAlpha * slabVisibility(depth);
  if (!gl_FrontFacing) alpha = alpha*alpha*alpha;
  classify(alpha);
  vec4 clip = uProj * vec4(depth*rayDir,1.0);
  gl_FragDepth = 0.5 * clip.z / clip.w + 0.5;
  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  vec3 v = normalize(-rayDir);
  vec3 l = normalize(vec3(-0.44, 0.72, 0.59));
  float nl = dot(n,l);
  float nh = max(0.0,dot(n,normalize(l+v)));
  float fill = 0.31 + 0.13 * n.y + 0.04 * uAmbient;
  float gloss = gl_FrontFacing ? 0.13 * pow(nh, 19.0) + 0.11 * pow(nh, 62.0) : 0.0;
  float grazing = pow(1.0-clamp(dot(v,n),0.0,1.0),4.0);
  vec3 col = vColor * (fill + 0.68 * max(0.0,nl));
  col = mix(col,vec3(1.0),gloss);
  col = mix(col,uRimColor,uRim*0.40*grazing);
  if (!gl_FrontFacing) col *= 0.72;
  col = mix(col, uBg, smoothstep(uFog.x, uFog.y, depth) * uFogStrength);
  outColor = vec4(uForced ? vColor : col,alpha);
}
`;

function upload(mesh: ProbeMesh, gl: WebGL2RenderingContext) {
  const vao = gl.createVertexArray();
  const points = gl.createBuffer();
  const indices = gl.createBuffer();
  if (!vao || !points || !indices) {
    gl.deleteVertexArray(vao);
    gl.deleteBuffer(points);
    gl.deleteBuffer(indices);
    throw new Error('Probe surface allocation failed');
  }
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, points);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
  for (let i = 0; i < 2; ++i) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12);
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao, points, indices, count: mesh.indices.length, spacing: mesh.spacing };
}

// Only visible atoms are pointer targets. Cull whole scanlines first and
// intersect both sides of the remaining triangles, after the pocket cut.
export function occludes(mesh: ProbeMesh, { origin, dir }: Ray, start: number, end: number): boolean {
  if (end <= start) return false;
  const { vertices: v, indices, rows } = mesh;
  const [dx, dy, dz] = dir;
  row: for (let k = 0; k < rows.length; k += 7) {
    let lo = start, hi = end;
    for (let j = 0; j < 3; ++j) {
      const d = dir[j]!, a = rows[k + j + 1]! - origin[j]!, b = rows[k + j + 4]! - origin[j]!;
      if (!d) {
        if (a > 0 || b < 0) continue row;
      } else {
        lo = Math.max(lo, (d > 0 ? a : b) / d);
        hi = Math.min(hi, (d > 0 ? b : a) / d);
        if (hi < lo) continue row;
      }
    }
    const limit = rows[k + 7] ?? indices.length;
    for (let i = rows[k]!; i < limit; i += 3) {
      // Möller–Trumbore without per-triangle heap allocations.
      const a = 6 * indices[i]!, b = 6 * indices[i + 1]!, c = 6 * indices[i + 2]!;
      const x = v[a]!, y = v[a + 1]!, z = v[a + 2]!;
      const ex = v[b]! - x, ey = v[b + 1]! - y, ez = v[b + 2]! - z;
      const fx = v[c]! - x, fy = v[c + 1]! - y, fz = v[c + 2]! - z;
      const px = dy * fz - dz * fy, py = dz * fx - dx * fz, pz = dx * fy - dy * fx;
      const det = ex * px + ey * py + ez * pz;
      if (Math.abs(det) < 1e-12) continue;
      const sx = origin[0] - x, sy = origin[1] - y, sz = origin[2] - z;
      const u = (sx * px + sy * py + sz * pz) / det;
      if (u < 0 || u > 1) continue;
      const qx = sy * ez - sz * ey, qy = sz * ex - sx * ez, qz = sx * ey - sy * ex;
      const w = (dx * qx + dy * qy + dz * qz) / det;
      if (w < 0 || u + w > 1) continue;
      const t = (fx * qx + fy * qy + fz * qz) / det;
      if (t >= start && t < end) return true;
    }
  }
  return false;
}

export function prepareProbe(mesh: ProbeMesh) {
  return {
    ...mesh,
    vertex: probeVertex,
    fragment: PROBE_FRAG,
    upload: (gl: WebGL2RenderingContext) => upload(mesh, gl),
    occludes: (ray: Ray, start: number, end: number) => occludes(mesh, ray, start, end),
  };
}

export type ProbeLayer = ReturnType<typeof prepareProbe>;
