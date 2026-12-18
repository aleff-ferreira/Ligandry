// All positions, radii, section planes and view-space separations are in angstroms.
// Column-major transforms, slot numbers and layer opacities come from the GL frame.
struct Frame {
  view: mat4x4f,
  proj: mat4x4f,
  pixels: vec4f,    // width, height, CSS ratio, sample index
  cut: vec4f,       // fog near/far, section depth and feather width
  light: vec4f,     // ambient, rim, fog strength, dark
  quality: vec4f,   // dots, engraved backdrop, refined contact sampling, forced colours
  box: vec4f,       // centre, face opacity
  extent: vec4f,    // half size, edge radius in pixels
  opacity: array<vec4f, 3>,
  rgb: array<vec4f, 50>,
}
struct Node { distance: f32, next: u32, rg: u32, ba: u32 }
struct Lists { count: atomic<u32>, heads: array<atomic<u32>> }
@group(0) @binding(0) var<uniform> f: Frame;
@group(0) @binding(1) var<storage,read_write> lists: Lists;
@group(0) @binding(2) var<storage,read_write> nodes: array<Node>;

fn address(xy: vec2u) -> u32 { return xy.y * u32(f.pixels.x) + xy.x; }
fn tint(id: u32) -> vec3f { return f.rgb[id].rgb; }
fn linear(c: vec3f) -> vec3f {
  return select(pow((c+0.055)/1.055, vec3f(2.4)), c/12.92, c<=vec3f(0.04045));
}
fn srgb(c: vec3f) -> vec3f {
  return select(1.055*pow(c, vec3f(1.0/2.4))-0.055, 12.92*c, c<=vec3f(0.0031308));
}
fn push(xy: vec2u, distance: f32, c: vec3f, alpha: f32) {
  // Zero is the terminator. Full-precision depth, half-float linear RGBA.
  let id = atomicAdd(&lists.count, 1u);
  if (id < arrayLength(&nodes)) {
    let old = atomicExchange(&lists.heads[address(xy)], id+1u);
    nodes[id] = Node(distance, old, pack2x16float(c.rg), pack2x16float(vec2f(c.b,alpha)));
  }
}
// A centred ray in motion. At rest, a rotated four-point pattern visits
// each row and column once. Only the pixel footprint changes between passes.
fn offsetPx() -> vec2f {
  let samples = array(vec2f(0),vec2f(-1,-3),vec2f(3,-1),vec2f(1,3),vec2f(-3,1));
  return samples[u32(f.pixels.w)] * 0.125;
}
fn offsetClip() -> vec2f { return offsetPx()*vec2f(2,-2)/f.pixels.xy; }
fn ray(pixel: vec2f) -> vec3f {
  return vec3f(((pixel+offsetPx())/f.pixels.xy*2-1)*vec2f(1,-1)/vec2f(f.proj[0].x,f.proj[1].y), -1);
}
// Each refined ray integrates a quarter of a pixel. Use the corresponding
// linear width for silhouette coverage without altering the model radius.
fn filterWidth() -> f32 { return select(1.0,0.5,f.pixels.w>0); }
fn pixelSize(z: f32) -> f32 { return 2*z/(f.proj[1].y*f.pixels.y); }
fn eye(p: vec3f) -> vec3f { return (f.view*vec4f(p,1)).xyz; }
fn project(p: vec3f) -> vec4f {
  let clip = f.proj*vec4f(p,1);
  return vec4f(clip.xy-offsetClip()*clip.w, (clip.z+clip.w)*0.5, clip.w);
}
fn corner(i: u32) -> vec2f { return vec2f(f32(i&1u), f32(i>>1u))*2-1; }
fn layerAlpha(id: f32) -> f32 { return f.opacity[u32(id)/4u][u32(id)%4u]; }

struct Vertex {
  @builtin(position) pos: vec4f,
  @location(0) a: vec4f,
  @location(1) b: vec4f,
  @location(2) attrs: vec4f,
}
struct Hit {
  @builtin(frag_depth) depth: f32,
  @location(0) lit: vec4f,
  @location(1) geometry: vec4f,
}

// Two soft studio sources. Neutral reflection is evaluated separately from the
// palette. Integrate the broad key over the normal footprint on subpixel bonds.
fn material(base: vec3f, n: vec3f, v: vec3f, z: f32, footprint: f32) -> vec3f {
  if (f.quality.w > 0) { return linear(base); }
  let key = normalize(vec3f(-0.46,0.74,0.62));
  let nl = dot(n,key);
  let nv = saturate(dot(n,v));
  let h = normalize(v+key);
  let nh = saturate(dot(n,h));
  // The wider lobe resolves even on a thin bond. The narrow reflection
  // broadens and loses peak intensity as its projected footprint shrinks.
  let blur = saturate(footprint*footprint*2.4);
  let a2 = 0.036+0.21*blur;
  let denom = 1+(a2-1)*nh*nh;
  let distribution = a2/(denom*denom);
  let r = reflect(-v,n);
  let grazing = pow(1-nv,4);
  // Integrate a rectangular softbox along the key direction and the
  // reflected strip at the far edge. Both responses are achromatic.
  let horizontal = normalize(cross(key,vec3f(0,1,0)));
  let vertical = cross(horizontal,key);
  let spread = min(0.32,1.2*footprint);
  let distance = abs(vec2f(dot(r,horizontal),dot(r,vertical)));
  let source = (1-smoothstep(vec2f(0.10,0.025),vec2f(0.41,0.16)+spread,distance));
  let panel = source.x*source.y*step(0.0,dot(r,key))/(1+6*spread);
  let strip = smoothstep(0.77,0.995,dot(r,normalize(vec3f(0.83,-0.26,-0.50))));
  let lower = saturate(dot(n,normalize(vec3f(0.2,-0.95,0.25))));
  let fill = 0.075*f.light.x+0.022*(1+n.y)+0.091*lower;
  let diffuse = saturate((nl+0.15)/1.15);
  let energy = min(1.21, fill+diffuse*(0.52+0.62*diffuse));
  let spec = 0.015*distribution*smoothstep(0,0.55,nl)+0.55*panel;
  let gloss = mix(0.70,1.0,f.light.w)*(spec+strip*(0.18+0.26*grazing));
  let c = mix(linear(base)*energy,vec3f(1),min(0.84,gloss));
  let rim = mix(c,linear(tint(1)),0.77*f.light.y*grazing*(0.45+0.55*n.y*n.y));
  // Vellum reflects much more energy than the ink background. A matched
  // linear fog coefficient would bleach its atom and element colours.
  let extinction = f.light.z*mix(0.17,1.42,f.light.w);
  return mix(rim,linear(tint(0)),smoothstep(f.cut.x,f.cut.y,z)*extinction);
}

fn hit(pixel: vec2f, p: vec3f, normal: vec3f, slot: u32, layer: f32, coverage: f32, footprint: f32) -> Hit {
  let clip = project(p);
  let d = clip.z/clip.w;
  if (d<0 || d>1 || p.z>=0) { discard; }
  let slab = select(1.0, smoothstep(f.cut.z-max(0.0001,f.cut.w),f.cut.z,-p.z), layer==0);
  let a = coverage*layerAlpha(layer)*slab;
  if (a<=0) { discard; }
  let n = normalize(normal);
  let color = material(tint(slot),n,normalize(-p),-p.z,footprint);
  if (slot==6u) {
    // Negative distance tags the existing dimmed-through-solid box treatment.
    // Preserve contrast on the overlay while letting the molecule lead.
    // Raise the edge to its full emphasis while a face is being edited.
    let emphasis = smoothstep(1.4,2.1,f.extent.w/f.pixels.z);
    let alpha = select(mix(mix(0.78,0.42,f.light.w),0.95,emphasis),0.95,f.quality.w>0);
    push(vec2u(pixel), p.z, linear(tint(6)), alpha*a);
    discard;
  }
  if (a < 1.0) {
    push(vec2u(pixel), -p.z, color, a);
    discard;
  }
  return Hit(d,vec4f(color,1),vec4f(n,-p.z));
}

fn radius(z: f32, r: f32, layer: f32) -> f32 {
  return select(r,max(r,pixelSize(z)*1.1*f.pixels.z),layer==0);
}
// Conservative perspective bounds. The hit point, not the proxy, determines depth.
fn bounds(p: vec3f, r: f32, sign: vec2f) -> vec2f {
  let z = max(-p.z,0.001);
  let slope = p.xy/z;
  let extent = r*(1+abs(slope))/max(0.001,z-r);
  return (slope+sign*extent)*vec2f(f.proj[0].x,f.proj[1].y)+sign*2/f.pixels.xy-offsetClip();
}
@vertex fn atom(@builtin(vertex_index) i:u32, @location(0) s:vec4f, @location(1) attrs:vec2f) -> Vertex {
  let p = eye(s.xyz);
  let r = radius(-p.z,s.w,attrs.y);
  return Vertex(vec4f(bounds(p,r,corner(i)),0,1),vec4f(p,r),vec4f(0),vec4f(attrs,0,0));
}
@fragment fn sphere(v:Vertex) -> Hit {
  let rd = normalize(ray(v.pos.xy));
  let c = v.a.xyz;
  let r = v.a.w;
  let offset = dot(c,rd)*rd-c;
  let disc = r*r-dot(offset,offset);
  let width = pixelSize(-c.z)*filterWidth();
  let cover = saturate(0.5+disc/(2*r*width));
  let norm = offset-rd*sqrt(max(0,disc));
  return hit(v.pos.xy,c+norm,norm,u32(v.attrs.x),v.attrs.y,cover,width/r);
}

@vertex fn rod(@builtin(vertex_index) i:u32,@location(0) start:vec3f,@location(1) end:vec3f,@location(2) attrs:vec4f) -> Vertex {
  let a = eye(start);
  let b = eye(end);
  let z = -0.5*(a.z+b.z);
  let r = select(radius(z,attrs.x,attrs.w),f.extent.w*pixelSize(z),attrs.y==6);
  let sign = corner(i);
  let rect = sign*max(sign*bounds(a,r,sign),sign*bounds(b,r,sign));
  return Vertex(vec4f(rect,0,1),vec4f(a,r),vec4f(b,0),attrs);
}
// Finite cylinder with exact circular section and end planes, including head-on views.
@fragment fn cylinder(v:Vertex) -> Hit {
  let a = v.a.xyz;
  let r = v.a.w;
  let axis = v.b.xyz-a;
  let len = length(axis);
  if (len<0.00001) { discard; }
  let t = axis/len;
  let rd = normalize(ray(v.pos.xy));
  let k = dot(t,rd);
  let u = dot(t,a);
  let d = rd-k*t;
  let o = t*u-a;
  let dd = dot(d,d);
  let closest = -dot(d,o)/max(dd,1e-12);
  let perp = o+d*closest;
  let disc = r*r-dot(perp,perp);
  let near = closest-sqrt(max(0,disc)/max(dd,1e-12));
  let cap = select(len,0.0,k>=0);
  let capHit = (cap+u)/select(k,1.0,abs(k)<1e-7);
  let plane = abs(k)>1e-7 && (dd<1e-10 || capHit>near);
  let p = rd*select(near,capHit,plane);
  let h = dot(p-a,t);
  let radial = p-a-t*h;
  let width = pixelSize(-p.z)*filterWidth();
  let sd = select(disc,r*r-dot(radial,radial),plane);
  var cover = saturate(0.5+sd/(2*r*width));
  if (!plane) { cover *= saturate(0.5+min(h,len-h)/width); }
  let slot = u32(select(v.attrs.y,v.attrs.z,h>0.5*len));
  return hit(v.pos.xy,p,select(radial,select(t,-t,k>0),plane),slot,v.attrs.w,cover,width/r);
}

@vertex fn sweep(@builtin(vertex_index) i:u32,
  @location(0) a:vec4f,@location(1) ta:vec4f,@location(2) x:vec4f,
  @location(3) b:vec4f,@location(4) tb:vec4f,@location(5) y:vec4f) -> Vertex {
  let end = (i&1u)==0u;
  let center = select(a,b,end);
  let tangent = select(ta,tb,end);
  let axis = select(x,y,end);
  let angle = 6.28318530718*f32((i/2u)%24u)/24;
  let radial = axis.xyz*cos(angle)+cross(tangent.xyz,axis.xyz)*sin(angle);
  let normal = (f.view*vec4f(radial-tangent.xyz*tangent.w,0)).xyz;
  let r = radius(-eye(center.xyz).z,center.w,0);
  let p = eye(center.xyz+r*radial);
  return Vertex(project(p),vec4f(p,r),vec4f(normal,0),vec4f(axis.w,0,0,0));
}
@fragment fn spline(v:Vertex) -> Hit {
  if (dot(v.b.xyz,v.a.xyz)>0) { discard; }
  return hit(v.pos.xy,v.a.xyz,v.b.xyz,u32(round(v.attrs.x)),0,1,pixelSize(-v.a.z)/v.a.w);
}

// A solvent boundary is not a second ligand. The cut exposes the backs
// of the same indexed triangles. Show the interior with a matte finish.
@vertex fn probe(@location(0) position:vec3f,@location(1) normal:vec3f) -> Vertex {
  let p = eye(position);
  let n = f.view * vec4f(normal,0);
  return Vertex(project(p),vec4f(p,1),vec4f(n.xyz,dot(n.xyz,p)),vec4f(0));
}
@fragment fn solvent(v:Vertex,@builtin(front_facing) front:bool) -> Hit {
  // The interpolated tangent planes estimate the sag of the smooth
  // patch under each pixel. Match the depth used by contact shadows to
  // that curvature. The correction is zero at vertices and silhouettes.
  let rayDir = v.a.xyz / -v.a.z;
  let slope = dot(v.b.xyz,rayDir);
  let sag = 0.5 * (v.b.w-dot(v.b.xyz,v.a.xyz));
  let shift = clamp(sag * sign(slope) / max(0.16,abs(slope)), -0.16,0.16);
  let p = v.a.xyz + rayDir * shift * smoothstep(0.04,0.26,abs(slope));
  let clip = project(p);
  let fade = layerAlpha(0)*smoothstep(f.cut.z-max(0.0001,f.cut.w),f.cut.z,-p.z);
  let a = select(fade*fade*fade,fade,front);
  if (a<=0) { discard; }
  let n = normalize(select(-v.b.xyz,v.b.xyz,front));
  let matte = select(0.65,0.33,front);
  let response = material(tint(8),n,normalize(-p),-p.z,max(matte,pixelSize(-p.z)/1.4));
  let factor = select(0.57,1.0,front || f.quality.w>0);
  let color = response*factor;
  if (a<1) {
    push(vec2u(v.pos.xy), -p.z, color, a);
    discard;
  }
  return Hit(clip.z/clip.w,vec4f(color,1),vec4f(n,-p.z));
}

@vertex fn samplePoint(@builtin(vertex_index) i:u32,@location(0) p:vec3f,@location(1) n:vec3f) -> Vertex {
  let offset = corner(i);
  let pos = eye(p);
  let extent = (f.quality.x+filterWidth())*0.5;
  let q = pos+vec3f(offset*extent*pixelSize(-pos.z),0);
  return Vertex(project(q),vec4f(q,1),(f.view*vec4f(n,0)),vec4f(offset*extent,0,0));
}
@fragment fn disc(v:Vertex) -> Hit {
  if (v.b.z < -0.05) { discard; }
  return hit(v.pos.xy,v.a.xyz,v.b.xyz,8u,0,saturate(0.5+(0.5*f.quality.x-length(v.attrs.xy))/filterWidth()),0.35);
}
@vertex fn screen(@builtin(vertex_index) i:u32) -> @builtin(position) vec4f {
  return vec4f(corner(i),0,1);
}
@fragment fn faces(@builtin(position) p:vec4f) -> Hit {
  let inv = transpose(mat3x3f(f.view[0].xyz,f.view[1].xyz,f.view[2].xyz));
  let o = inv*(-f.view[3].xyz)-f.box.xyz;
  let d = inv*ray(p.xy);
  let t0 = (-f.extent.xyz-o)/d;
  let t1 = (f.extent.xyz-o)/d;
  let lo = min(t0,t1);
  let hi = max(t0,t1);
  let a = max(max(lo.x,lo.y),lo.z);
  let b = min(min(hi.x,hi.y),hi.z);
  if (a<b && b>0) {
    // Match the optical density of the original display-referred graticule
    // when working in linear light. Do not alter scientific layer opacities.
    let density = f.box.w*mix(1.35,0.15,f.light.w);
    if (a>0) { push(vec2u(p.xy),a,linear(tint(6)),density); }
    push(vec2u(p.xy),b,linear(tint(6)),density);
  }
  discard;
  return Hit();
}
