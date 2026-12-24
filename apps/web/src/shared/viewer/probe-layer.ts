// Loaded only for a completed probe. The normal viewer path pays for
// neither the extra shaders nor a triangle intersection routine.
import type { Ray } from './camera';
import { SLOT } from './palette';
import { DEPTH_STEPS, DEPTH_ZERO, type DepthField, type ProbeMesh } from './probe-surface';

const PROBE_VERT = `
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
out vec3 vNormal;
out vec3 vPos;
out float vTangent;
void main() {
  vPos = (uView * vec4(aPosition, 1.0)).xyz;
  vNormal = mat3(uView) * aNormal;
  vTangent = dot(vNormal, vPos);
  gl_Position = uProj * vec4(vPos, 1.0);
}
`;

// The surface comes on two grids: a fine one in a ball around the pocket and a coarse one around that. They overlap by a hair,
// so no gap opens between them. The interpolated tangent planes estimate the sag of the smooth patch under each pixel, so the
// depth follows the surface and not the triangle.
const PROBE_FRAG = `
in vec3 vNormal;
in vec3 vPos;
in float vTangent;
uniform vec4 uRegion;
uniform bool uFine;
layout(location = 0) out vec4 outColor;
void main() {
  float beyond = distance(vPos, (uView * vec4(uRegion.xyz, 1.0)).xyz) - uRegion.w;
  if (uFine ? beyond > 0.0 : beyond < -0.3) discard;
  vec3 rayDir = vPos / -vPos.z;
  float slope = dot(vNormal, rayDir);
  float sag = gl_FrontFacing ? 0.5 * max(0.0, vTangent - dot(vNormal, vPos)) : 0.0;
  vec3 p = vPos + rayDir * clamp(sag * sign(slope) / max(0.16, abs(slope)), -0.16, 0.16) * smoothstep(0.04, 0.26, abs(slope));
  if (cutAway(p, 0.0)) discard;
  float alpha = uLayerAlpha[0];
  classify(alpha);
  vec4 clip = uProj * vec4(p, 1.0);
  gl_FragDepth = 0.5 * clip.z / clip.w + 0.5;
  // Where the grids meet, each may lie a hair behind the other and must not stand in its shade.
  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  outColor = vec4(uPass > 1.5 ? vec3(0.0) : shade(uPalette[${SLOT.DOT}], SATIN, p + n * 0.15 * (1.0 - smoothstep(0.25, 0.6, abs(beyond))), n), alpha);
}
`;

// The cut through the solid protein, as cutFace() in gpu/resolve.wgsl has it: a polished section through clear resin, with a
// fine line at every angstrom of depth below the surface. The colour is multiplied by the opacity already.
const CUT_FRAG = `
uniform highp sampler2D uDepth;
uniform bool uSees;
uniform sampler3D uField;
uniform sampler3D uCloser;
uniform vec4 uGrid;
uniform vec4 uFiner;
uniform vec4 uRegion;
uniform float uTone;
uniform float uLeast;
layout(location = 0) out vec4 outColor;
float depthIn(sampler3D map, vec4 grid, vec3 p) {
  vec3 size = vec3(textureSize(map, 0));
  // A cubic B-spline of the grid in eight readings (Sigg and Hadwiger 2005), so that the lines have no corners at its cells.
  vec3 q = (p - grid.xyz) / grid.w;
  vec3 i = floor(q);
  vec3 t = q - i;
  vec3 o = 1.0 - t;
  vec3 w1 = 2.0 / 3.0 - 0.5 * t * t * (2.0 - t);
  vec3 g0 = o * o * o / 6.0 + w1;
  vec3 low = (i - 0.5 + w1 / g0) / size;
  vec3 high = (i + 1.5 + t * t * t / 6.0 / (1.0 - g0)) / size;
  float sum = 0.0;
  for (int k = 0; k < 8; ++k) {
    vec3 up = vec3(k & 1, (k >> 1) & 1, k >> 2);
    vec3 w = mix(g0, 1.0 - g0, up);
    sum += w.x * w.y * w.z * textureLod(map, mix(low, high, up), 0.0).r;
  }
  return (sum * 255.0 - ${DEPTH_ZERO}.0) / ${DEPTH_STEPS}.0;
}
float below(vec3 r) {
  vec3 p = transpose(mat3(uView)) * (r * section() - uView[3].xyz);
  // The finer surface knows only what lies inside its ball: where the nearest surface lies outside it, its depth is too great, and
  // always a depth beyond the ball's edge. It is trusted as far as its depth falls short of the edge by half an angstrom.
  float reach = uRegion.w - distance(p, uRegion.xyz);
  if (reach <= 0.0) return depthIn(uField, uGrid, p);
  float fine = depthIn(uCloser, uFiner, p);
  float trust = smoothstep(0.0, 1.0, reach - abs(fine) - 0.5);
  return trust < 1.0 ? mix(depthIn(uField, uGrid, p), fine, trust) : fine;
}
void main() {
  vec3 r = vec3((2.0 * gl_FragCoord.xy / uViewport - 1.0) / vec2(uProj[0][0], uProj[1][1]), -1.0);
  float d = below(r);
  if (d <= uLeast) discard;
  float through = 0.0;
  if (uSees) {
    float far = uProj[3][2] / (2.0 * texelFetch(uDepth, ivec2(gl_FragCoord.xy), 0).r - 1.0 + uProj[2][2]);
    through = exp(-(far - section()) * length(r) / 1.1);
  }
  float px = perPixel(-section());
  float e = max(px, 0.05) / section();
  float slope = max(0.05, length(vec2(below(r + vec3(e, 0.0, 0.0)) - d, below(r + vec3(0.0, e, 0.0)) - d)) / (e * section()));
  float level = floor(d + 0.5);
  float ink = level < 1.0 || level > 5.0 ? 0.0
    : 0.5 * saturate(0.5 * uRatio - abs(d - level) / slope / px + 0.5) * smoothstep(0.12, 0.4, slope) * exp(-0.3 * (level - 1.0));
  ink = max(ink, outline(d / slope / px));
  vec3 tone = shade(mix(uBg, uPalette[${SLOT.DOT}], uTone), FACE, r * section(), vec3(0.0, 0.0, 1.0));
  outColor = vec4(mix(tone * (1.0 - through), uPalette[${SLOT.INK3}], ink), 1.0 - through * (1.0 - ink)) * uLayerAlpha[0];
}
`;

const NOWHERE: DepthField = { size: [1, 1, 1], origin: [0, 0, 0], data: new Uint8Array(1) };

function upload(gl: WebGL2RenderingContext, meshes: ProbeMesh[]) {
  const buffers: (WebGLBuffer | null)[] = [];
  const store = (target: number, data: Float32Array | Uint32Array) => {
    const buffer = gl.createBuffer();
    buffers.push(buffer);
    gl.bindBuffer(target, buffer);
    gl.bufferData(target, data, gl.STATIC_DRAW);
  };
  const shells = meshes.map((mesh) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    store(gl.ARRAY_BUFFER, mesh.vertices);
    for (let i = 0; i < 2; ++i) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12);
    }
    store(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
    return { vao, count: mesh.indices.length };
  });
  gl.bindVertexArray(null);
  // The depths below each surface, which the cut is drawn from.
  const fields = [0, 1].map((k) => {
    const { size, data } = meshes[k]?.depth ?? NOWHERE;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, ...size, 0, gl.RED, gl.UNSIGNED_BYTE, data);
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, filter, gl.LINEAR);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, wrap, gl.CLAMP_TO_EDGE);
    return texture;
  });
  gl.bindTexture(gl.TEXTURE_3D, null);
  const region = meshes[1]?.region;
  return {
    shells,
    fields,
    grids: [0, 1].map((k) => [...(meshes[k]?.depth ?? NOWHERE).origin, meshes[k]?.spacing ?? 1]),
    region: region ? [...region.center, region.radius] : [0, 0, 0, -1e9],
    dispose() {
      for (const { vao } of shells) gl.deleteVertexArray(vao);
      for (const buffer of buffers) gl.deleteBuffer(buffer);
      for (const texture of fields) gl.deleteTexture(texture);
    },
  };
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

/** The whole surface, and the finer one around the pocket once there is one. */
export function prepareProbe(mesh: ProbeMesh, fine?: ProbeMesh) {
  return {
    ...mesh,
    fine,
    vertex: PROBE_VERT,
    fragment: PROBE_FRAG,
    cut: CUT_FRAG,
    upload: (gl: WebGL2RenderingContext) => upload(gl, fine ? [mesh, fine] : [mesh]),
    occludes: (ray: Ray, start: number, end: number) => occludes(mesh, ray, start, end),
  };
}

export type ProbeLayer = ReturnType<typeof prepareProbe>;
