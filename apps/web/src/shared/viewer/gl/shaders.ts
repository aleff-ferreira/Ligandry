// GLSL ES 3.00 for the viewer. Atoms are ray-cast sphere impostors (exact silhouettes and depth at any zoom), bonds and the
// backbone are instanced cylinders, the surface is point sprites, the box is thin cylinders plus faint faces. One shading
// function lights them all: a key light and a fill in view space, a hemisphere term, a soft specular, an edge (rim) term
// that separates objects from the stage, and depth cueing toward the background colour.
import { LAYER_COUNT } from '../scene';
import { SLOT_COUNT } from '../palette';

const HEADER = `#version 300 es
precision highp float;
precision highp int;
`;

const FRAME_UNIFORMS = `
uniform mat4 uView;
uniform mat4 uProj;
uniform vec2 uViewport;
uniform vec3 uPalette[${SLOT_COUNT}];
uniform float uLayerAlpha[${LAYER_COUNT}];
`;

const SHADING = `
uniform vec3 uBg;
uniform vec3 uRimColor;
uniform float uRim;
uniform float uAmbient;
uniform vec2 uFog;
uniform float uFogStrength;
uniform float uAA;
uniform vec2 uSlab;
uniform float uMinPx;

// Receptor parts nearer to the camera than the focus plane fade out (a slab around what is being looked at), so a pocket
// buried in a protein is not hidden behind the protein. The fade is a dither: it needs no sorting and writes depth.
float slabVisibility(float depth) {
  return clamp((depth - (uSlab.x - uSlab.y)) / max(uSlab.y, 0.001), 0.0, 1.0);
}

// Interleaved gradient noise (Jimenez 2014): a fade by dithering that has no visible grid and needs no sorting.
float bayer(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

vec3 shade(vec3 base, vec3 n, vec3 toEye, float depth) {
  vec3 key = normalize(vec3(-0.45, 0.65, 0.62));
  vec3 fill = normalize(vec3(0.7, -0.25, 0.35));
  float d1 = max(dot(n, key), 0.0);
  float d2 = max(dot(n, fill), 0.0);
  float hemi = 0.5 + 0.5 * n.y;
  float lit = uAmbient + 0.6 * d1 + 0.14 * d2 + 0.12 * hemi;
  vec3 h = normalize(key + toEye);
  float spec = pow(max(dot(n, h), 0.0), 38.0) * 0.26 * step(0.0, d1);
  float rim = pow(1.0 - max(dot(n, toEye), 0.0), 2.6);
  vec3 col = base * min(lit, 1.12) + spec * mix(vec3(1.0), base, 0.3);
  col = mix(col, uRimColor, rim * uRim);
  float fog = smoothstep(uFog.x, uFog.y, depth) * uFogStrength;
  return mix(col, uBg, fog);
}
`;

export const SPHERE_VERT = `${HEADER}${FRAME_UNIFORMS}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aSphere;
layout(location = 2) in vec2 aMeta;
out vec3 vCenter;
out float vRadius;
out vec3 vPos;
out vec3 vColor;
out float vAlpha;
out float vSlab;
uniform float uMinPx;
void main() {
  vec4 vc = uView * vec4(aSphere.xyz, 1.0);
  float r = aSphere.w;
  float slabbed = step(aMeta.y, 0.5);
  // Thin receptor parts never get thinner than about a pixel, however far the camera is.
  r = max(r, slabbed * uMinPx * max(-vc.z, 0.01) * 2.0 / (uProj[1][1] * uViewport.y));
  float d2 = dot(vc.xyz, vc.xyz);
  float d = sqrt(d2);
  float cz = -vc.z;
  float alpha = uLayerAlpha[int(aMeta.y + 0.5)];
  if (cz <= 0.0 || d <= r * 1.001 || alpha <= 0.001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vCenter = vec3(0.0); vRadius = 0.0; vPos = vec3(0.0); vColor = vec3(0.0); vAlpha = 0.0; vSlab = 0.0;
    return;
  }
  float cosT = cz / d;
  float sinT = sqrt(max(1.0 - cosT * cosT, 0.0));
  float sinA = r / d;
  float cosA = sqrt(max(1.0 - sinA * sinA, 0.0));
  float cosTA = cosT * cosA - sinT * sinA;
  float h = r / max(cosTA, 0.05);
  vec3 pos = vec3(vc.xy + aCorner * h, vc.z);
  vCenter = vc.xyz;
  vRadius = r;
  vPos = pos;
  vColor = uPalette[int(aMeta.x + 0.5)];
  vAlpha = alpha;
  vSlab = slabbed;
  gl_Position = uProj * vec4(pos, 1.0);
}
`;

export const SPHERE_FRAG = `${HEADER}${FRAME_UNIFORMS}${SHADING}
in vec3 vCenter;
in float vRadius;
in vec3 vPos;
in vec3 vColor;
in float vAlpha;
in float vSlab;
layout(location = 0) out vec4 outColor;
void main() {
  vec3 dir = normalize(vPos);
  float b = dot(dir, vCenter);
  float c = dot(vCenter, vCenter) - vRadius * vRadius;
  float disc = b * b - c;
  float w = fwidth(disc);
  float cov = uAA > 0.5 ? clamp(0.5 + disc / max(w, 1e-8), 0.0, 1.0) : step(0.0, disc);
  if (cov <= 0.0) discard;
  float t = b - sqrt(max(disc, 0.0));
  vec3 hit = dir * t;
  float alpha = vAlpha * mix(1.0, slabVisibility(-hit.z), vSlab);
  if (alpha <= 0.002) discard;
  if (alpha < 0.999 && alpha <= bayer(gl_FragCoord.xy)) discard;
  vec3 n = normalize(hit - vCenter);
  vec4 clip = uProj * vec4(hit, 1.0);
  gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;
  outColor = vec4(shade(vColor, n, -dir, -hit.z), cov);
}
`;

export const CYLINDER_VERT = `${HEADER}${FRAME_UNIFORMS}
layout(location = 0) in vec4 aRing;
layout(location = 1) in vec3 aA;
layout(location = 2) in vec3 aB;
layout(location = 3) in vec4 aMeta;
uniform float uPixelRadius;
uniform float uMinPx;
out vec3 vNormal;
out vec3 vColor;
out float vAlpha;
out float vDepth;
out float vSlab;
void main() {
  vec3 axis = aB - aA;
  float len = max(length(axis), 1e-5);
  vec3 w = axis / len;
  vec3 helper = abs(w.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 u = normalize(cross(w, helper));
  vec3 v = cross(w, u);
  vec3 radial = u * aRing.x + v * aRing.y;
  vec3 center = aA + axis * aRing.z;
  float r = aMeta.x;
  vec4 vcen = uView * vec4(center, 1.0);
  float slabbed = step(aMeta.w, 0.5);
  float perPixel = max(-vcen.z, 0.01) * 2.0 / (uProj[1][1] * uViewport.y);
  r = max(r, slabbed * uMinPx * perPixel);
  if (uPixelRadius > 0.0) r = uPixelRadius * perPixel;
  vec4 vp = uView * vec4(center + radial * r, 1.0);
  vNormal = mat3(uView) * radial;
  vColor = uPalette[int(mix(aMeta.y, aMeta.z, aRing.w) + 0.5)];
  vAlpha = uLayerAlpha[int(aMeta.w + 0.5)];
  vDepth = -vp.z;
  vSlab = slabbed;
  gl_Position = uProj * vp;
}
`;

export const CYLINDER_FRAG = `${HEADER}${FRAME_UNIFORMS}${SHADING}
in vec3 vNormal;
in vec3 vColor;
in float vAlpha;
in float vDepth;
in float vSlab;
uniform float uUnlit;
uniform float uOpacity;
layout(location = 0) out vec4 outColor;
void main() {
  float alpha = vAlpha * mix(1.0, slabVisibility(vDepth), vSlab);
  if (alpha <= 0.002) discard;
  if (alpha < 0.999 && alpha <= bayer(gl_FragCoord.xy)) discard;
  vec3 n = normalize(vNormal);
  vec3 col = uUnlit > 0.5 ? mix(vColor, uBg, smoothstep(uFog.x, uFog.y, vDepth) * uFogStrength * 0.6) : shade(vColor, n, vec3(0.0, 0.0, 1.0), vDepth);
  outColor = vec4(col, uOpacity);
}
`;

export const FACE_VERT = `${HEADER}${FRAME_UNIFORMS}
layout(location = 0) in vec3 aCorner;
uniform vec3 uCenter;
uniform vec3 uHalf;
void main() {
  gl_Position = uProj * uView * vec4(uCenter + aCorner * uHalf, 1.0);
}
`;

export const FACE_FRAG = `${HEADER}
uniform vec3 uColor;
uniform float uFaceAlpha;
layout(location = 0) out vec4 outColor;
void main() {
  outColor = vec4(uColor * uFaceAlpha, uFaceAlpha);
}
`;

export const DOT_VERT = `${HEADER}${FRAME_UNIFORMS}
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
uniform float uPointSize;
out vec3 vNormal;
out float vDepth;
void main() {
  vec4 vp = uView * vec4(aPos, 1.0);
  vNormal = mat3(uView) * aNormal;
  vDepth = -vp.z;
  gl_PointSize = uPointSize;
  gl_Position = uProj * vp;
}
`;

export const DOT_FRAG = `${HEADER}${FRAME_UNIFORMS}${SHADING}
in vec3 vNormal;
in float vDepth;
uniform vec3 uDotColor;
layout(location = 0) out vec4 outColor;
void main() {
  vec2 pc = gl_PointCoord * 2.0 - 1.0;
  if (dot(pc, pc) > 1.0) discard;
  vec3 n = normalize(vNormal);
  if (n.z < -0.05) discard;
  float visible = slabVisibility(vDepth);
  if (visible <= 0.002 || (visible < 0.999 && visible <= bayer(gl_FragCoord.xy))) discard;
  float lit = 0.4 + 0.75 * max(dot(n, normalize(vec3(-0.45, 0.65, 0.62))), 0.0);
  float fog = smoothstep(uFog.x, uFog.y, vDepth) * uFogStrength;
  outColor = vec4(mix(uDotColor * lit, uBg, fog), 1.0);
}
`;

export const BACKDROP_VERT = `${HEADER}
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.999, 1.0);
}
`;

export const BACKDROP_FRAG = `${HEADER}
uniform vec2 uViewport;
uniform vec3 uBg;
uniform vec3 uGridMinor;
uniform vec3 uGridMajor;
uniform float uGridPx;
uniform float uVignette;
layout(location = 0) out vec4 outColor;
float line(float coordinate, float period) {
  float d = abs(fract(coordinate / period - 0.5) - 0.5) * period;
  return 1.0 - smoothstep(0.0, 1.0, d);
}
void main() {
  vec2 p = gl_FragCoord.xy;
  float minor = max(line(p.x, uGridPx), line(p.y, uGridPx));
  float major = max(line(p.x, uGridPx * 5.0), line(p.y, uGridPx * 5.0));
  vec3 col = mix(uBg, uGridMinor, minor);
  col = mix(col, uGridMajor, major);
  vec2 q = (p / uViewport - 0.5) * vec2(uViewport.x / uViewport.y, 1.0);
  float v = smoothstep(0.35, 0.95, length(q));
  col = mix(col, uBg * (1.0 - uVignette), v * 0.9);
  outColor = vec4(col, 1.0);
}
`;
