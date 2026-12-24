// GLSL ES 3.00 for the viewer where there is no WebGPU: the shapes, the section and the light of gpu/bench.wgsl, drawn straight
// to a multisampled canvas. Atoms are ray-cast spheres (exact silhouettes and depth at any zoom); bonds and the backbone are
// instanced meshes. The key light has a depth map; how open a point is to the sky comes from the depths on the screen, afterwards.
import { KEY, SKY, SKY_LEAN } from '../gpu/light';
import { LAYER_COUNT } from '../scene';
import { SLOT, SLOT_COUNT } from '../palette';

export const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DShadow;
precision highp sampler3D;
`;

// `uPlane` gives the reader's depth of a point of this view, which may be the lamp's. `uSlab` is the depth of the section, its
// feather, whether the protein is drawn as a solid body, and the least radius of a line in pixels.
export const FRAME_UNIFORMS = `
uniform mat4 uView;
uniform mat4 uProj;
uniform vec4 uPlane;
uniform vec4 uSlab;
uniform vec2 uViewport;
uniform vec3 uPalette[${SLOT_COUNT}];
uniform float uLayerAlpha[${LAYER_COUNT}];
float perPixel(float z) { return max(-z, 0.01) * 2.0 / (uProj[1][1] * uViewport.y); }
float section() { return uSlab.x - 0.5 * uSlab.y; }
float readerDepth(vec3 p) { return dot(uPlane.xyz, p) + uPlane.w; }
// One plane cuts everything of a solid protein: its surface, its atoms and its sticks.
bool cutAway(vec3 p, float layer) { return layer < 0.5 && uSlab.z > 0.5 && readerDepth(p) < section(); }
`;

export const SHADING = `
uniform vec3 uBg;
uniform float uAmbient;
uniform vec3 uFog;
uniform float uAA;
uniform float uRatio;
uniform bool uForced;
// 0 draws what is whole, 1 what is partly transparent, over it, and 2 the depth map of the key light.
uniform float uPass;
uniform sampler2DShadow uKeyMap;
uniform mat4 uToKey;
uniform float uTexel;

const float PI = 3.14159265;
const float SATIN = 0.0;
const float ENAMEL = 1.0;
const float METAL = 2.0;
const float FACE = 3.0;
const vec3 KEY = vec3(${KEY.join()});
const vec3 SKY = vec3(${SKY.join()});
const float LEAN = ${SKY_LEAN};

void classify(float a) {
  if (uPass > 1.5 ? a <= 0.5 : a < 0.002 || (a >= 0.998) == (uPass > 0.5)) discard;
}
float saturate(float x) { return clamp(x, 0.0, 1.0); }
float kindOf(float slot, float layer) { return slot == ${SLOT.METAL}.0 ? METAL : layer > 1.5 ? ENAMEL : SATIN; }
// The firm line around a cut, by the distance from its edge in pixels.
float outline(float inward) { return 0.8 * saturate(1.1 * uRatio - inward + 0.5); }
vec3 linear(vec3 c) { return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, lessThanEqual(c, vec3(0.04045))); }
vec3 srgb(vec3 c) { return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, 12.92 * c, lessThanEqual(c, vec3(0.0031308))); }
float openSky(vec3 n) { return (1.0 + LEAN * 0.6666667 * dot(n, SKY)) / (1.0 + LEAN * 0.6666667); }

float keySeen(vec3 p) {
  if (uTexel <= 0.0) return 1.0;
  vec4 q = uToKey * vec4(p, 1.0);
  vec3 at = q.xyz / q.w;
  at.y = 1.0 - at.y;
  float edge = min(min(at.x, at.y), min(1.0 - at.x, 1.0 - at.y));
  if (edge <= 0.0) return 1.0;
  float sum = 0.0;
  for (int i = 0; i < 9; ++i) {
    vec2 o = vec2(i % 3, i / 3) - 1.0;
    sum += (2.0 - abs(o.x)) * (2.0 - abs(o.y)) * texture(uKeyMap, vec3(at.xy + o * 1.5 / vec2(textureSize(uKeyMap, 0)), at.z));
  }
  return mix(1.0, sum / 16.0, saturate(edge * 24.0));
}

// The colour of a surface point, as shade() in gpu/bench.wgsl has it: a surface that faces the light in the open shows exactly
// the colour of the palette, and all light is white.
vec3 shade(vec3 colour, float kind, vec3 p, vec3 n) {
  if (uForced) return colour;
  vec3 base = linear(colour);
  vec3 v = normalize(-p);
  float nl = dot(n, KEY);
  float key = nl > 0.2 ? nl : nl < -0.2 ? 0.0 : (nl + 0.2) * (nl + 0.2) / 0.8;
  if (key > 0.0) key *= keySeen(p + n * uTexel * (1.0 + 1.2 * (1.0 - abs(nl))));
  float sky = openSky(n);
  float nv = saturate(dot(n, v));
  float rough = kind == ENAMEL ? 0.115 : 0.17;
  vec3 f0 = kind == METAL ? base : vec3(0.045);
  float a2 = rough * rough + 0.011;
  vec3 h = normalize(v + KEY);
  float nh = saturate(dot(n, h));
  float lit = saturate(nl);
  float d = (a2 - 1.0) * nh * nh + 1.0;
  float g = 0.5 / (lit * sqrt(nv * nv * (1.0 - a2) + a2) + max(nv, 0.02) * sqrt(lit * lit * (1.0 - a2) + a2) + 1e-5);
  vec3 gloss = (f0 + (1.0 - f0) * pow(1.0 - saturate(dot(v, h)), 5.0)) * g * a2 / (d * d) * (1.0 - uAmbient) * step(0.0, nl) * key * PI;
  vec3 fresnel = f0 + (max(vec3(1.0 - rough * 3.2), f0) - f0) * pow(1.0 - nv, 5.0);
  gloss += fresnel * uAmbient * (1.0 + LEAN * dot(reflect(-v, n), SKY)) / (1.0 + LEAN * 0.6666667);
  vec3 body = kind == METAL ? vec3(0.0) : base * (1.0 - 0.6 * fresnel);
  vec3 c = srgb(body * ((1.0 - uAmbient) * key + uAmbient * sky) + (kind == FACE ? vec3(0.0) : gloss));
  return mix(min(c, 1.0), uBg, smoothstep(uFog.x, uFog.y, -p.z) * uFog.z);
}
`;

// Nothing thinner than a pixel, and nothing of the receptor in front of the section: there it tapers to a point.
const TAPER = `
float kept(vec3 p) {
  float k = smoothstep(uSlab.x - max(0.0001, uSlab.y), uSlab.x, readerDepth(p));
  return k > 0.004 ? k : 0.0;
}
float least(vec3 p) { return uSlab.w * perPixel(p.z); }
float grown(vec3 p, float r, float layer) {
  if (layer > 0.5 || uSlab.z > 0.5) return r;
  float k = kept(p);
  return k > 0.0 ? max(r * k, least(p)) : 0.0;
}
`;

export const SPHERE_VERT = `${HEADER}${FRAME_UNIFORMS}${TAPER}
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aSphere;
layout(location = 2) in vec2 aMeta;
out vec3 vPos;
flat out vec4 vBall;
flat out vec2 vMeta;
void main() {
  vec3 c = (uView * vec4(aSphere.xyz, 1.0)).xyz;
  float r = grown(c, aSphere.w, aMeta.y);
  float d = length(c);
  vBall = vec4(c, r);
  vMeta = aMeta;
  vPos = c;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  if (r <= 0.0 || c.z >= 0.0 || d <= r * 1.001 || uLayerAlpha[int(aMeta.y)] <= 0.001) return;
  float cosT = -c.z / d;
  float sinA = r / d;
  vPos.xy += aCorner * r / max(cosT * sqrt(1.0 - sinA * sinA) - sqrt(max(1.0 - cosT * cosT, 0.0)) * sinA, 0.05);
  gl_Position = uProj * vec4(vPos, 1.0);
}
`;

export const SPHERE_FRAG = `${HEADER}${FRAME_UNIFORMS}${SHADING}
in vec3 vPos;
flat in vec4 vBall;
flat in vec2 vMeta;
layout(location = 0) out vec4 outColor;
void main() {
  vec3 dir = normalize(vPos);
  float r = vBall.w;
  float b = dot(dir, vBall.xyz);
  vec3 offset = vBall.xyz - b * dir;
  float disc = r * r - dot(offset, offset);
  float cov = uAA > 0.5 ? saturate(0.5 + disc / max(fwidth(disc), 1e-8)) : step(0.0, disc);
  if (cov <= 0.0) discard;
  float alpha = uLayerAlpha[int(vMeta.y)];
  classify(alpha);
  vec3 hit = dir * (b - sqrt(max(disc, 0.0)));
  vec3 n = (hit - vBall.xyz) / r;
  vec3 base = uPalette[int(vMeta.x)];
  float kind = kindOf(vMeta.x, vMeta.y);
  if (cutAway(hit, vMeta.y)) {
    if (uPass > 1.5) discard;
    // The flat face the plane leaves in an atom. Where atoms overlap, the point belongs to the one it lies deepest in.
    vec3 q = -dir / dir.z * section();
    vec3 o = q - vBall.xyz;
    float power = dot(o, o) - r * r;
    if (power > 0.0) discard;
    if (r >= 1.0) base = mix(mix(uBg, base, 0.6), uPalette[${SLOT.INK3}], outline((sqrt(max(0.0, r * r - o.z * o.z)) - length(o.xy)) / perPixel(q.z)));
    hit = q * (0.9999 + 5e-3 * power / section());
    n = vec3(0.0, 0.0, 1.0);
    kind = FACE;
    cov = 1.0;
  }
  vec4 clip = uProj * vec4(hit, 1.0);
  gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;
  outColor = vec4(uPass > 1.5 ? vec3(0.0) : shade(base, kind, hit, n), cov * alpha);
}
`;

export const CYLINDER_VERT = `${HEADER}${FRAME_UNIFORMS}${TAPER}
layout(location = 0) in vec4 aRing;
layout(location = 1) in vec3 aA;
layout(location = 2) in vec3 aB;
layout(location = 3) in vec4 aMeta;
layout(location = 4) in vec2 aFlare;
uniform float uPixelRadius;
out vec3 vNormal;
out vec3 vPos;
out float vAlpha;
out float vGap;
flat out vec2 vMeta;
void main() {
  vec3 axis = aB - aA;
  float len = max(length(axis), 1e-5);
  vec3 w = axis / len;
  vec3 u = normalize(cross(w, abs(w.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 radial = u * aRing.x + cross(w, u) * aRing.y;
  vec3 center = aA + axis * aRing.z;
  vec3 c = (uView * vec4(center, 1.0)).xyz;
  // The squared radius of a bond that flows into its atoms grows with the square of the distance from its waist.
  float off = aRing.z * len - aFlare.y;
  float r = aFlare.x > 0.0 ? sqrt(aMeta.x * aMeta.x + aFlare.x * off * off) : grown(c, aMeta.x, aMeta.w);
  if (uPixelRadius > 0.0) r = uPixelRadius * perPixel(c.z);
  vPos = (uView * vec4(center + radial * r, 1.0)).xyz;
  vNormal = mat3(uView) * (radial * r - w * (aFlare.x * off));
  vMeta = vec2(aRing.w < 0.5 ? aMeta.y : aMeta.z, aMeta.w);
  vAlpha = uLayerAlpha[int(aMeta.w)];
  vGap = min(aRing.z, 1.0 - aRing.z) * len;
  gl_Position = r > 0.0 ? uProj * vec4(vPos, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}
`;

// The section of the backbone: a superellipse that is a circle where the band is as thick as it is wide.
export const SWEEP_VERT = `${HEADER}${FRAME_UNIFORMS}${TAPER}
layout(location = 0) in vec4 aRing;
layout(location = 1) in vec4 aPoint;
layout(location = 2) in vec4 aSide;
layout(location = 3) in vec4 aAlong;
layout(location = 4) in vec4 aRate;
layout(location = 5) in vec4 bPoint;
layout(location = 6) in vec4 bSide;
layout(location = 7) in vec4 bAlong;
layout(location = 8) in vec4 bRate;
out vec3 vNormal;
out vec3 vPos;
out float vAlpha;
out float vGap;
flat out vec2 vMeta;
void main() {
  bool first = aRing.z < 0.5;
  vec4 centre = first ? aPoint : bPoint;
  vec4 side = first ? aSide : bSide;
  vec4 along = first ? aAlong : bAlong;
  vec4 rate = first ? aRate : bRate;
  vec3 c = (uView * vec4(centre.xyz, 1.0)).xyz;
  float e = 1.0 - 0.46 * clamp((centre.w / side.w - 1.0) * 0.7, 0.0, 1.0);
  vec2 cs = aRing.xy;
  vec2 unit = sign(cs) * pow(abs(cs), vec2(e));
  // In front of the section the band narrows to a fine line and goes on: a chain that is out of the way has not ended.
  float k = rate.w < 0.5 ? kept(c) : 1.0;
  vec2 extent = max(vec2(centre.w, side.w) * k, vec2(least(c)));
  vec3 up = cross(along.xyz, side.xyz);
  vec2 across = normalize(sign(cs) * pow(abs(cs), vec2(2.0 - e)) / vec2(centre.w, side.w));
  vec2 run = vec2(rate.x * unit.x - side.w * unit.y * rate.z, rate.y * unit.y + centre.w * unit.x * rate.z);
  vPos = c + mat3(uView) * (side.xyz * extent.x * unit.x + up * extent.y * unit.y);
  vNormal = mat3(uView) * (side.xyz * across.x + up * across.y - along.xyz * dot(across, run));
  vMeta = vec2(aAlong.w, rate.w);
  vGap = 0.0;
  vAlpha = uLayerAlpha[int(rate.w)] * mix(0.42 * smoothstep(0.25, 0.8, -vPos.z / uSlab.x), 1.0, smoothstep(0.02, 0.2, k));
  gl_Position = uProj * vec4(vPos, 1.0);
}
`;

// `uEdge` draws the edges of the search box, inked like a reticle: the length of the firm arms at its corners, and how far it is
// being edited. Its first number is how strong the line is, and 0 for everything that is not an edge.
export const ROD_FRAG = `${HEADER}${FRAME_UNIFORMS}${SHADING}
in vec3 vNormal;
in vec3 vPos;
in float vAlpha;
in float vGap;
flat in vec2 vMeta;
uniform vec3 uEdge;
layout(location = 0) out vec4 outColor;
void main() {
  if (cutAway(vPos, vMeta.y)) discard;
  vec3 base = uPalette[int(vMeta.x)];
  if (uEdge.x > 0.0) {
    outColor = vec4(base, uEdge.x * mix(mix(0.3, 0.86, 1.0 - smoothstep(uEdge.y * 0.9, uEdge.y, vGap)), 0.95, uEdge.z));
    return;
  }
  classify(vAlpha);
  if (uPass > 1.5) return;
  // The inside of a stick, seen where the plane opened it, is the flat face of the cut.
  outColor = vec4(gl_FrontFacing ? shade(base, kindOf(vMeta.x, vMeta.y), vPos, normalize(vNormal)) : shade(base, FACE, vPos, vec3(0.0, 0.0, 1.0)), vAlpha);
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

// A contact dot is a small disc that lies on the atom it samples, so a field of them shows how the surface turns.
export const DOT_VERT = `${HEADER}${FRAME_UNIFORMS}${TAPER}
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
uniform vec2 uDot;
out vec3 vNormal;
out vec3 vPos;
flat out float vSpread;
void main() {
  vPos = (uView * vec4(aPos, 1.0)).xyz;
  vNormal = mat3(uView) * aNormal;
  float radius = max(uDot.x / perPixel(vPos.z), uDot.y);
  vSpread = 1.0 + 1.0 / radius;
  gl_PointSize = 2.0 * radius + 2.0;
  gl_Position = kept(vPos) > 0.0 && vNormal.z > 0.05 ? uProj * vec4(vPos, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}
`;

export const DOT_FRAG = `${HEADER}${FRAME_UNIFORMS}${SHADING}
in vec3 vNormal;
in vec3 vPos;
flat in float vSpread;
layout(location = 0) out vec4 outColor;
void main() {
  vec2 pc = (gl_PointCoord * 2.0 - 1.0) * vec2(vSpread, -vSpread);
  vec3 n = normalize(vNormal);
  float r = length(vec3(pc, dot(pc, n.xy) / n.z));
  float cover = saturate(0.5 + (1.0 - r) / max(1e-4, fwidth(r)));
  if (cover <= 0.0) discard;
  classify(uLayerAlpha[0]);
  outColor = vec4(shade(uPalette[${SLOT.DOT}], SATIN, vPos, n), uLayerAlpha[0] * cover);
}
`;

export const SCREEN_VERT = `${HEADER}
uniform float uAt;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, uAt, 1.0);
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
  vec3 col = mix(mix(uBg, uGridMinor, minor), uGridMajor, major);
  vec2 q = (p / uViewport - 0.5) * vec2(uViewport.x / uViewport.y, 1.0);
  float light = 1.0 - smoothstep(0.0, 1.15, length(q - vec2(-0.23, 0.28)));
  col += (uGridMajor - uBg) * (0.54 * light);
  col = mix(col, uBg * (1.0 - uVignette), smoothstep(0.35, 1.1, length(q)) * 0.9);
  // Less than one step of still, ordered noise, so that the soft gradient never shows a band.
  outColor = vec4(col + (fract(52.9829189 * fract(dot(floor(p), vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0, 1.0);
}
`;

// How closed a point is to the sky, from the depths around it. Paired horizons around each pixel cancel the slope of a flat
// surface, and samples beyond the local neighbourhood (in Å) cast no shade across a gap. A fixed spiral avoids swimming noise.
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
  return dz * inversesqrt(d2 + 0.0001) * (1.0 - smoothstep(1.0, 12.0, d2));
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
    ivec2 offset = ivec2(round(axis * (1.25 + (uGridFloor + 2.4 * fraction * fraction) / scale)));
    float r = length(vec2(offset)) * scale;
    // A triangulated surface is a little uneven, and its hollows must not be drawn twice.
    ao += clamp(horizon(p + offset, here, r) + horizon(p - offset, here, r) - (uGridFloor > 0.0 ? 0.16 : 0.045), 0.0, 1.0);
    axis = mat2(-0.737369, 0.67549, -0.67549, -0.737369) * axis;
  }
  outColor = vec4(0.0, 0.0, 0.0, min(0.46, (uGridFloor > 0.0 ? 0.8 : 1.1) * ao / float(uPairs)));
}
`;
