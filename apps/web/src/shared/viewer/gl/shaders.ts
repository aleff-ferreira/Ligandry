// GLSL ES 3.00 for the viewer. Atoms are ray-cast sphere impostors (exact silhouettes and depth at any zoom), bonds and the
// backbone are instanced cylinders, surfaces use points or indexed triangles, the box is thin cylinders plus faint faces. One shading
// function lights them all: a key light and a fill in view space, a hemisphere term, a soft specular, an edge (rim) term
// that separates objects from the stage, and depth cueing toward the background colour.
import { LAYER_COUNT } from '../scene';
import { SLOT_COUNT } from '../palette';

export const HEADER = `#version 300 es
precision highp float;
precision highp int;
`;

export const FRAME_UNIFORMS = `
uniform mat4 uView;
uniform mat4 uProj;
uniform vec2 uViewport;
uniform vec3 uPalette[${SLOT_COUNT}];
uniform float uLayerAlpha[${LAYER_COUNT}];
`;

export const SHADING = `
uniform vec3 uBg;
uniform vec3 uRimColor;
uniform float uRim;
uniform float uAmbient;
uniform vec2 uFog;
uniform float uFogStrength;
uniform float uAA;
uniform vec2 uSlab;
uniform float uMinPx;

// The opaque pass establishes depth. Only samples within the feather or a pose crossfade
// enter the second, depth-tested pass. The underlying surface is visible through the veil.
uniform float uVeil;
float slabVisibility(float depth) {
  return smoothstep(uSlab.x - uSlab.y, uSlab.x, depth);
}
void classify(float a) {
  if (a < 0.001 || (a >= 0.999) == (uVeil > 0.5)) discard;
}

// Neutral dielectric under two broad studio sources. The key and a grazing strip
// share one normal distribution. Their reflections stay separate from the albedo.
vec3 shade(vec3 base, vec3 n, vec3 v, float depth) {
  vec3 l = normalize(vec3(-0.44, 0.72, 0.59));
  vec3 h = normalize(l + v);
  float nl = dot(n, l);
  float nv = clamp(dot(n, v), 0.0, 1.0);
  float nh = max(dot(n, h), 0.0);
  float diffuse = max(0.0, (nl + 0.16) / 1.16);
  float bounce = 0.18 * max(dot(n, normalize(vec3(0.35, -0.92, 0.12))), 0.0);
  float fill = 0.12 * (0.5 + 0.5 * n.y) + bounce;
  float energy = uAmbient * 0.57 + fill + 0.88 * diffuse;
  float a2 = 0.034 + 0.19 * min(1.0, dot(fwidth(n), fwidth(n)));
  float den = 1.0 + (a2 - 1.0) * nh * nh;
  float ggx = a2 / (den * den);
  float fresnel = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
  float spec = 0.022 * ggx * smoothstep(0.0, 0.5, nl);
  vec3 reflected = reflect(-v, n);
  float strip = smoothstep(0.74, 0.97, dot(reflected, normalize(vec3(0.83, -0.32, -0.53))));
  vec3 col = base * min(energy, 1.12);
  col += (1.0 - col) * (spec + strip * (0.17 + 0.23 * fresnel));
  col = mix(col, uRimColor, uRim * fresnel * (0.45 + 0.55 * n.y * n.y));
  return mix(col, uBg, smoothstep(uFog.x, uFog.y, depth) * uFogStrength);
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
  vec3 offset = vCenter - b * dir;
  float disc = vRadius * vRadius - dot(offset, offset);
  float w = fwidth(disc);
  float cov = uAA > 0.5 ? clamp(0.5 + disc / max(w, 1e-8), 0.0, 1.0) : step(0.0, disc);
  if (cov <= 0.0) discard;
  float t = b - sqrt(max(disc, 0.0));
  vec3 hit = dir * t;
  float alpha = vAlpha * mix(1.0, slabVisibility(-hit.z), vSlab);
  classify(alpha);
  vec3 n = normalize(hit - vCenter);
  vec4 clip = uProj * vec4(hit, 1.0);
  gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;
  outColor = vec4(shade(vColor, n, -dir, -hit.z), cov * alpha);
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

export const SWEEP_VERT = `${HEADER}${FRAME_UNIFORMS}
layout(location = 0) in vec4 aRing;
layout(location = 1) in vec4 aPoint;
layout(location = 2) in vec4 aTangent;
layout(location = 3) in vec4 aAxis;
layout(location = 4) in vec4 bPoint;
layout(location = 5) in vec4 bTangent;
layout(location = 6) in vec4 bAxis;
uniform float uMinPx;
out vec3 vNormal;
out vec3 vColor;
out float vAlpha;
out float vDepth;
out float vSlab;
void main() {
  vec4 p = aRing.z < 0.5 ? aPoint : bPoint;
  vec4 t = aRing.z < 0.5 ? aTangent : bTangent;
  vec4 axis = aRing.z < 0.5 ? aAxis : bAxis;
  vec3 radial = axis.xyz * aRing.x + cross(t.xyz, axis.xyz) * aRing.y;
  vec4 vp = uView * vec4(p.xyz, 1.0);
  float radius = max(p.w, uMinPx * max(-vp.z, 0.01) * 2.0 / (uProj[1][1] * uViewport.y));
  vp.xyz += mat3(uView) * radial * radius;
  vNormal = mat3(uView) * (radial - t.w * t.xyz);
  vColor = uPalette[int(axis.w + 0.5)];
  vSlab = 1.0;
  vDepth = -vp.z;
  vAlpha = uLayerAlpha[0];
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
  classify(alpha);
  vec3 n = normalize(vNormal);
  vec3 viewDir = normalize(vec3((1.0 - 2.0 * gl_FragCoord.xy / uViewport) / vec2(uProj[0][0], uProj[1][1]), 1.0));
  vec3 col = uUnlit > 0.5 ? mix(vColor, uBg, smoothstep(uFog.x, uFog.y, vDepth) * uFogStrength * 0.6) : shade(vColor, n, viewDir, vDepth);
  outColor = vec4(col, uOpacity * alpha);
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
  pc.y = -pc.y;
  float dz = dot(pc, vNormal.xy) / max(0.35, vNormal.z);
  float d = dot(pc, pc) + dz * dz;
  float cover = 1.0 - smoothstep(0.46, 1.0, d);
  if (cover <= 0.0) discard;
  vec3 n = normalize(vNormal);
  if (n.z < -0.05) discard;
  float visible = slabVisibility(vDepth);
  classify(visible);
  outColor = vec4(shade(uDotColor, n, vec3(0.0, 0.0, 1.0), vDepth), visible * cover);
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
  float v = smoothstep(0.35, 1.1, length(q));
  float light = 1.0 - smoothstep(0.0, 1.15, length(q - vec2(-0.23, 0.28)));
  col += (uGridMajor - uBg) * (0.54 * light);
  col = mix(col, uBg * (1.0 - uVignette), v * 0.9);
  outColor = vec4(col, 1.0);
}
`;


// Paired horizons around each pixel cancel the slope of a flat surface. Samples
// beyond the local neighbourhood (in Å) cannot cast a false shadow across a gap.
// A fixed spiral avoids swimming noise when the camera or a measurement moves.
export const CONTACT_FRAG = `${HEADER}
uniform highp sampler2D uDepth;
uniform mat4 uProj;
uniform vec2 uViewport;
uniform int uPairs;
uniform float uGridFloor;
layout(location = 0) out vec4 outColor;
float depthAt(ivec2 p) {
  if (any(lessThan(p, ivec2(0))) || any(greaterThanEqual(p, ivec2(uViewport)))) return 1e6;
  float z = texelFetch(uDepth, p, 0).r;
  return z >= 1.0 ? 1e6 : uProj[3][2] / (2.0 * z - 1.0 + uProj[2][2]);
}
float horizon(ivec2 p, float here, float r) {
  float dz = here - depthAt(p);
  float d2 = r*r + dz*dz;
  return dz * inversesqrt(d2 + 0.0001) * (1.0 - smoothstep(0.5, 7.84, d2));
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float here = depthAt(p);
  if (here > 1e5) discard;
  float scale = 2.0 * here / (uProj[1][1] * uViewport.y);
  vec2 axis = vec2(-0.52, 0.854);
  float ao = 0.0;
  for (int i = 0; i < 24; ++i) {
    if (i == uPairs) break;
    float fraction = fract(0.375 * float(i) + 0.08);
    ivec2 offset = ivec2(round(axis * (1.25 + (uGridFloor + 1.65 * fraction * fraction) / scale)));
    float r = length(vec2(offset)) * scale;
    float a = horizon(p + offset, here, r);
    float b = horizon(p - offset, here, r);
    float towardKey = dot(axis, vec2(-0.52, 0.854));
    float slope = clamp(a + b - 0.045, 0.0, 1.0);
    ao += slope * (0.82 + 0.32 * towardKey * (a - b));
    axis = mat2(-0.737369, 0.67549, -0.67549, -0.737369) * axis;
  }
  // Short soft shadows from the same broad key. Compare the ray with a
  // finite thickness in view space, rejecting unrelated foreground layers.
  float shadow = 0.0;
  for (int i = 0; i < 9; ++i) {
    float r = 0.2 + float(i) * 0.32;
    vec2 q = vec2(-0.52, 0.854) * r / scale;
    vec2 penumbra = vec2(0.854, 0.52) * (float(i % 3) - 1.0) * 0.14 * r / scale;
    float delta = here - depthAt(p + ivec2(round(q + penumbra))) - r * 0.70;
    shadow += smoothstep(0.06, 0.35, delta) * (1.0 - smoothstep(0.65, 1.9, delta));
  }
  outColor = vec4(0.0, 0.0, 0.0, min(0.51, 1.24 * ao / float(uPairs) + 0.05 * shadow));
}
`;
