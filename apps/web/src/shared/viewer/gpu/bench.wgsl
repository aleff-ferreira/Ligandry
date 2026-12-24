// The shapes on the stage and the light that falls on them. Positions, radii, section planes and separations are in
// angstroms, in the space of whoever looks: the reader, or a lamp that takes its depth map with the same shapes.
struct Frame {
  view: mat4x4f,
  proj: mat4x4f,
  toKey: mat4x4f,   // from the reader's space to the depth map of the key light, and to that of the sky
  toSky: mat4x4f,
  pixels: vec4f,    // width, height, CSS ratio, width of the coverage filter in pixels
  cut: vec4f,       // fog near and far, section depth, feather
  light: vec4f,     // share of the sky, edge light, fog strength, dark
  quality: vec4f,   // radius of a contact dot, engraved backdrop, reach of a neighbour's shade, forced colours
  box: vec4f,       // centre, face opacity
  extent: vec4f,    // half size, edge width in pixels
  plane: vec4f,     // the reader's depth of a point of this view
  sample: vec4f,    // offset of the ray in pixels, veil, 0 estimated light or 1 sampled light or 2 a lamp's own view
  key: vec4f,       // direction of the key in this picture, texel of its map
  sky: vec4f,       // direction in the sky, texel of its map
  turn: vec4f,      // number of the picture, its weight in the mean, size of the maps, thickness of a neighbour
  field: vec4f,     // where the grid of depths below the surface begins, and its spacing
  closer: vec4f,    // the same for the finer surface around the pocket
  region: vec4f,    // the ball in which the finer surface is drawn, none if its radius is negative
  opacity: array<vec4f, 3>,
  rgb: array<vec4f, 50>,
}
struct Node { distance: f32, next: u32, rg: u32, ba: u32 }
struct Lists { count: atomic<u32>, heads: array<atomic<u32>> }
@group(0) @binding(0) var<uniform> f: Frame;
@group(0) @binding(1) var<storage,read_write> lists: Lists;
@group(0) @binding(2) var<storage,read_write> nodes: array<Node>;
@group(0) @binding(3) var keyMap: texture_depth_2d;
@group(0) @binding(4) var skyMap: texture_depth_2d;
@group(0) @binding(5) var nearer: sampler_comparison;
@group(0) @binding(6) var depths: texture_3d<f32>;
@group(0) @binding(7) var smoothly: sampler;
@group(0) @binding(8) var closerDepths: texture_3d<f32>;

// What a surface is made of: a satin ceramic for the protein, enamel for a docked molecule, metal, and the matte face of a cut.
const SATIN = 0.0;
const ENAMEL = 1.0;
const METAL = 2.0;
const FACE = 3.0;

fn address(xy: vec2u) -> u32 { return xy.y * u32(f.pixels.x) + xy.x; }
fn tint(id: u32) -> vec3f { return f.rgb[id].rgb; }
fn linear(c: vec3f) -> vec3f {
  return select(pow((c+0.055)/1.055, vec3f(2.4)), c/12.92, c<=vec3f(0.04045));
}
fn srgb(c: vec3f) -> vec3f {
  return select(1.055*pow(c, vec3f(1.0/2.4))-0.055, 12.92*c, c<=vec3f(0.0031308));
}
fn luminance(c: vec3f) -> f32 { return dot(c, vec3f(0.2126,0.7152,0.0722)); }
fn push(xy: vec2u, distance: f32, c: vec3f, alpha: f32) {
  // Zero is the terminator. Full-precision depth, half-float linear RGBA.
  let id = atomicAdd(&lists.count, 1u);
  if (id < arrayLength(&nodes)) {
    let old = atomicExchange(&lists.heads[address(xy)], id+1u);
    nodes[id] = Node(distance, old, pack2x16float(c.rg), pack2x16float(vec2f(c.b,alpha)));
  }
}
fn offsetClip() -> vec2f { return f.sample.xy*vec2f(2,-2)/f.pixels.xy; }
fn ray(pixel: vec2f) -> vec3f {
  return vec3f(((pixel+f.sample.xy)/f.pixels.xy*2-1)*vec2f(1,-1)/vec2f(f.proj[0].x,f.proj[1].y), -1);
}
fn pixelSize(z: f32) -> f32 { return 2*max(z,0.01)/(f.proj[1].y*f.pixels.y); }
fn eye(p: vec3f) -> vec3f { return (f.view*vec4f(p,1)).xyz; }
fn project(p: vec3f) -> vec4f {
  let clip = f.proj*vec4f(p,1);
  return vec4f(clip.xy-offsetClip()*clip.w, (clip.z+clip.w)*0.5, clip.w);
}
fn corner(i: u32) -> vec2f { return vec2f(f32(i&1u), f32(i>>1u))*2-1; }
fn layerAlpha(id: f32) -> f32 { return f.opacity[u32(id)/4u][u32(id)%4u]; }
fn readerDepth(p: vec3f) -> f32 { return dot(f.plane.xyz,p)+f.plane.w; }
fn unturned(v: vec3f) -> vec3f { return transpose(mat3x3f(f.view[0].xyz,f.view[1].xyz,f.view[2].xyz))*v; }
fn section() -> f32 { return f.cut.z-0.5*f.cut.w; }
// Where the protein is drawn as a solid body, one plane cuts everything of it: the surface, its atoms and its sticks.
fn solid() -> bool { return f.turn.w>2; }
fn cutAway(p: vec3f, layer: f32) -> bool { return layer==0 && solid() && readerDepth(p)<section(); }

// Light. The sky's radiance leans towards SKY, so what it gives an open surface is known exactly, and a direction drawn with
// the density of that radiance brings every picture the same energy. The numbers are those of gpu/light.ts.
const SKY = vec3f(-0.1001805,0.4207582,0.9016247);
const LEAN = 0.78;
const PI = 3.14159265359;
fn openSky(n: vec3f) -> f32 { return (1+LEAN*0.6666667*dot(n,SKY))/(1+LEAN*0.6666667); }

fn seen(map: texture_depth_2d, m: mat4x4f, p: vec3f, wide: f32) -> f32 {
  let q = m*vec4f(p,1);
  let at = q.xyz/q.w;
  let edge = min(min(at.x,at.y),min(1-at.x,1-at.y));
  if (edge<=0) { return 1; }
  var sum = 0.0;
  if (wide==0) { sum = textureSampleCompareLevel(map,nearer,at.xy,at.z); }
  else {
    // A soft edge of one width: nine bilinear comparisons cover a tent of six texels.
    for (var i=0; i<9; i++) {
      let o = vec2f(f32(i%3)-1,f32(i/3)-1);
      sum += (2-abs(o.x))*(2-abs(o.y))*textureSampleCompareLevel(map,nearer,at.xy+o*wide/f.turn.z,at.z);
    }
    sum /= 16;
  }
  return mix(1,sum,saturate(edge*24));
}

fn microfacet(n: vec3f, v: vec3f, l: vec3f, a2: f32, f0: vec3f) -> vec3f {
  let nl = saturate(dot(n,l));
  let nv = max(0.02,dot(n,v));
  let h = normalize(v+l);
  let nh = saturate(dot(n,h));
  let d = (a2-1)*nh*nh+1;
  let g = 0.5/(nl*sqrt(nv*nv*(1-a2)+a2)+nv*sqrt(nl*nl*(1-a2)+a2)+1e-5);
  let fresnel = f0+(1-f0)*pow(1-saturate(dot(v,h)),5);
  return fresnel*(nl*g*a2/(d*d));
}

// Where the two grids of the probe surface meet, each may lie a hair behind the other and must not stand in its shade.
fn seam(p: vec3f) -> f32 { return 0.15*(1-smoothstep(0.25,0.6,abs(distance(p,eye(f.region.xyz))-f.region.w))); }

// The colour of a surface point. A surface that faces the light in the open shows exactly the colour of the palette, and all
// light is white, so shading never moves a colour towards another one. `open` is the estimated share of the sky a point sees.
fn shade(colour: vec3f, kind: f32, p: vec3f, n: vec3f, open: f32) -> vec3f {
  let base = linear(colour);
  if (f.quality.w > 0) { return base; }
  let v = normalize(-p);
  let sampled = f.sample.w==1;
  let l = f.key.xyz;
  let nl = dot(n,l);
  let skyShare = f.light.x;
  let keyShare = 1-skyShare;
  // Both maps are read a little above the surface, along its normal, by about the size of a texel.
  let steep = 1+1.2*(1-abs(nl));
  let lift = seam(p);
  var key = 0.0;
  var sky = 0.0;
  let around = openSky(n);
  // What the neighbours that hide a part of the sky send back: grey, so an element never stains the one beside it.
  let bounce = 0.42*luminance(base)*around+0.03;
  if (sampled) {
    if (nl>0) { key = nl*seen(keyMap,f.toKey,p+n*(f.key.w*steep+lift),0); }
    let nw = dot(n,f.sky.xyz);
    if (nw>0) {
      let lit = seen(skyMap,f.toSky,p+n*(f.sky.w*(1+1.2*(1-nw))+lift),0);
      sky = 4*nw/(1+LEAN*0.6666667)*mix(bounce/around,1,lit);
    }
  } else {
    // The key is a disc of light, so the edge of its shade on a round body is soft.
    let s = 0.2;
    key = select(select((nl+s)*(nl+s)/(4*s),nl,nl>s),0.0,nl<-s);
    if (key>0) { key *= seen(keyMap,f.toKey,p+n*(f.key.w*steep+lift),1.5); }
    sky = mix(bounce,around,open);
  }
  let shadow = select(0.0,key/max(nl,0.02),nl>0);
  let nv = saturate(dot(n,v));
  var rough = 0.17;
  var f0 = vec3f(0.045);
  if (kind==ENAMEL) { rough = 0.115; }
  if (kind==METAL) { f0 = base; }
  let a2 = rough*rough+select(0.011,0.0,sampled);
  var gloss = microfacet(n,v,l,a2,f0)*PI*keyShare*shadow;
  // The sky mirrored at the edge of a round body. It follows how open the surface is, like the light the sky gives it.
  let r = reflect(-v,n);
  let mirrored = (1+LEAN*dot(r,SKY))/(1+LEAN*0.6666667);
  let grazing = pow(1-nv,5);
  let fresnel = f0+(max(vec3f(1-rough*3.2),f0)-f0)*grazing;
  gloss += fresnel*mirrored*skyShare*f.light.y*sky/around;
  if (kind==FACE) { gloss = vec3f(0); }
  let body = select(base*(1-0.6*fresnel),vec3f(0),kind==METAL);
  return body*(keyShare*key+skyShare*sky)+gloss;
}

// Air: what lies far behind the focus moves towards the stage, by equal steps for the eye in either theme.
fn veiled(c: vec3f, distance: f32) -> vec3f {
  return linear(mix(srgb(max(c,vec3f(0))),tint(0),smoothstep(f.cut.x,f.cut.y,distance)*f.light.z));
}

struct Vertex {
  @builtin(position) pos: vec4f,
  @location(0) @interpolate(flat) a: vec4f,      // the near end or the centre, and its radius
  @location(1) @interpolate(flat) b: vec4f,      // the far end
  @location(2) @interpolate(flat) c: vec4f,      // the squared radius along a rod: c.x + c.y s + c.z s²
  @location(3) @interpolate(flat) attrs: vec4f,  // slots and layer
}
struct Skin {
  @builtin(position) pos: vec4f,
  @location(0) p: vec4f,
  @location(1) n: vec4f,
  @location(2) @interpolate(flat) slot: f32,
  @location(3) @interpolate(flat) layer: f32,
}
struct Hit {
  @builtin(frag_depth) depth: f32,
  @location(0) colour: vec4f,
  @location(1) normal: vec2f,
}
// The firm line around a cut, by the distance from its edge in pixels.
fn outline(inward: f32) -> f32 { return 0.8*saturate((1.1*f.pixels.z-inward)/max(f.pixels.w,0.02)+0.5); }

struct Meet { p: vec3f, n: vec3f, cover: f32, h: f32 }

fn folded(n: vec3f) -> vec2f {
  let p = n.xy/(abs(n.x)+abs(n.y)+abs(n.z));
  return select(p,(1-abs(p.yx))*select(vec2f(-1),vec2f(1),p>=vec2f(0)),n.z<0);
}
fn unfolded(e: vec2f) -> vec3f {
  let z = 1-abs(e.x)-abs(e.y);
  let t = max(-z,0.0);
  return normalize(vec3f(e+select(vec2f(t),vec2f(-t),e>=vec2f(0)),z));
}
fn depthOf(p: vec3f) -> f32 {
  let clip = f.proj*vec4f(p,1);
  return (clip.z/clip.w+1)*0.5;
}
fn kindOf(slot: u32, layer: f32) -> f32 { return select(select(SATIN,ENAMEL,layer>=2),METAL,slot==30u); }

// A covered point: whole ones go to the geometry the light is computed from, the rest to the sorted lists.
fn place(pixel: vec2f, p: vec3f, normal: vec3f, colour: vec3f, layer: f32, kind: f32, coverage: f32) -> Hit {
  let d = depthOf(p);
  if (d<0 || d>1 || p.z>=0) { discard; }
  let a = coverage*layerAlpha(layer);
  if (a<=0.002) { discard; }
  let n = normalize(normal);
  if (layer==1) {
    // An edge of the search box. A negative distance marks it as dimmed, not hidden, behind a solid.
    push(vec2u(pixel), p.z, linear(colour), a*select(edgeInk(p),0.95,f.quality.w>0));
    discard;
  }
  if (a < 0.998) {
    // The last fraction of a pixel at an edge is taken to lie half in the shade, as edges in a protein mostly do.
    push(vec2u(pixel), -p.z, veiled(shade(colour,kind,p,n,select(0.85,0.5,coverage<1)),-p.z), a);
    discard;
  }
  return Hit(d,vec4f(colour,kind/8),folded(n));
}

// The edges of the search box are inked like a reticle: firm at the corners, fine between them.
fn edgeInk(p: vec3f) -> f32 {
  let q = abs(unturned(p-f.view[3].xyz)-f.box.xyz);
  let gap = f.extent.xyz-q;
  let along = max(gap.x,max(gap.y,gap.z));
  let arm = 0.16*min(f.extent.x,min(f.extent.y,f.extent.z))+0.6;
  let edited = smoothstep(1.4,2.1,f.extent.w/f.pixels.z);
  return mix(mix(0.3,0.86,1-smoothstep(arm*0.9,arm,along)),0.95,edited);
}

// Nothing thinner than a pixel, and nothing of the receptor in front of the section: there it tapers to a point.
fn spared(p: vec3f) -> f32 {
  let k = smoothstep(f.cut.z-max(0.0001,f.cut.w),f.cut.z,readerDepth(p));
  return select(0.0,k,k>0.004);
}
fn least(p: vec3f) -> f32 { return pixelSize(-p.z)*0.62*f.pixels.z; }
fn grown(p: vec3f, r: f32, layer: f32) -> f32 {
  if (layer!=0 || solid()) { return r; }
  let k = spared(p);
  return select(0.0,max(r*k,least(p)),k>0);
}
fn hidden(layer: f32) -> bool { return f.sample.w==2 && layerAlpha(layer)<=f.sample.z; }
fn away() -> Vertex { return Vertex(vec4f(2,2,2,1),vec4f(0),vec4f(0),vec4f(0),vec4f(0)); }

// Conservative perspective bounds. The point the ray meets, not the proxy, determines depth.
fn bounds(p: vec3f, r: f32, sign: vec2f) -> vec2f {
  let z = max(-p.z,0.001);
  let slope = p.xy/z;
  let extent = r*(1+abs(slope))/max(0.001,z-r);
  return (slope+sign*extent)*vec2f(f.proj[0].x,f.proj[1].y)+sign*2/f.pixels.xy-offsetClip();
}
@vertex fn atom(@builtin(vertex_index) i:u32, @location(0) s:vec4f, @location(1) attrs:vec2f) -> Vertex {
  let p = eye(s.xyz);
  let r = grown(p,s.w,attrs.y);
  if (r<=0 || hidden(attrs.y)) { return away(); }
  return Vertex(vec4f(bounds(p,r,corner(i)),0,1),vec4f(p,r),vec4f(0),vec4f(0),vec4f(attrs,0,0));
}
fn onSphere(v: Vertex) -> Meet {
  let rd = normalize(ray(v.pos.xy));
  let c = v.a.xyz;
  let r = v.a.w;
  let offset = dot(c,rd)*rd-c;
  let disc = r*r-dot(offset,offset);
  let width = pixelSize(-c.z)*f.pixels.w;
  let norm = offset-rd*sqrt(max(0,disc));
  return Meet(c+norm,norm,saturate(0.5+disc/(2*r*width)),0);
}
@fragment fn sphere(v:Vertex) -> Hit {
  let m = onSphere(v);
  let slot = u32(v.attrs.x);
  if (cutAway(m.p,v.attrs.y)) {
    // The flat face the plane leaves in an atom. Where atoms overlap, the point belongs to the one it lies deepest in, by the
    // power distance: the faces then meet in the very lines where the spheres themselves meet.
    let q = ray(v.pos.xy)*section();
    let o = q-v.a.xyz;
    let power = dot(o,o)-v.a.w*v.a.w;
    if (power>0) { discard; }
    let inward = (sqrt(max(0,v.a.w*v.a.w-o.z*o.z))-length(o.xy))/pixelSize(section());
    // A joint between two sticks is not an atom at its full size: it keeps the plain colour of its sticks.
    let tone = select(mix(mix(tint(0),tint(slot),0.6),tint(3),outline(inward)),tint(slot),v.a.w<1);
    return place(v.pos.xy,q*(0.9999+5e-3*power/section()),vec3f(0,0,1),tone,0,FACE,1);
  }
  return place(v.pos.xy,m.p,m.n,tint(slot),v.attrs.y,kindOf(slot,v.attrs.y),m.cover);
}
@fragment fn lampSphere(v:Vertex) -> @builtin(frag_depth) f32 {
  let m = onSphere(v);
  if (m.cover<0.5 || cutAway(m.p,v.attrs.y)) { discard; }
  return depthOf(m.p);
}

@vertex fn rod(@builtin(vertex_index) i:u32,@location(0) start:vec3f,@location(1) end:vec3f,@location(2) attrs:vec4f,@location(3) flare:vec2f) -> Vertex {
  let a = eye(start);
  let b = eye(end);
  let len = length(b-a);
  var ra = grown(a,attrs.x,attrs.w);
  var rb = grown(b,attrs.x,attrs.w);
  if (attrs.y==6) {
    ra = f.extent.w*0.5*pixelSize(-a.z);
    rb = f.extent.w*0.5*pixelSize(-b.z);
  }
  if ((ra<=0 && rb<=0) || hidden(attrs.w) || len<0.00001) { return away(); }
  let m = (rb-ra)/len;
  var c = vec3f(ra*ra,2*ra*m,m*m);
  if (flare.x>0) {
    c = vec3f(ra*ra+flare.x*flare.y*flare.y,-2*flare.x*flare.y,flare.x);
    ra = sqrt(c.x);
    rb = sqrt(max(0,c.x+len*(c.y+len*c.z)));
  }
  // A rectangle along the rod, not around it: a long thin edge covers few pixels.
  let half = 0.5*f.pixels.xy;
  let scale = vec2f(f.proj[0].x,f.proj[1].y);
  let za = max(-a.z,0.001);
  let zb = max(-b.z,0.001);
  let pa = a.xy/za*scale*half;
  let pb = b.xy/zb*scale*half;
  let ea = ra*(1+length(a.xy/za))/max(0.001,za-ra)*scale.y*half.y+2;
  let eb = rb*(1+length(b.xy/zb))/max(0.001,zb-rb)*scale.y*half.y+2;
  let run = pb-pa;
  let t = select(vec2f(1,0),run/length(run),length(run)>0.01);
  let side = corner(i);
  let e = max(ea,eb);
  let at = select(pa-t*e,pb+t*e,side.y>0)+vec2f(-t.y,t.x)*side.x*e;
  return Vertex(vec4f(at/half-offsetClip(),0,1),vec4f(a,ra),vec4f(b,len),vec4f(c,0),attrs);
}
// The surface of revolution whose squared radius is a quadratic along its axis: a cylinder, a cone or a hyperboloid, with
// its end planes. The ray starts beside the rod, so the numbers stay small however far away the eye is.
fn onRod(v: Vertex) -> Meet {
  let a = v.a.xyz;
  let len = v.b.w;
  let t = (v.b.xyz-a)/len;
  let rd = normalize(ray(v.pos.xy));
  let start = rd*dot(0.5*(a+v.b.xyz),rd);
  let o = start-a;
  let u = dot(o,t);
  let k = dot(rd,t);
  let oo = o-t*u;
  let dd = rd-t*k;
  let c = v.c.xyz;
  let qa = dot(dd,dd)-c.z*k*k;
  let qb = dot(oo,dd)-0.5*c.y*k-c.z*u*k;
  let qc = dot(oo,oo)-c.x-u*(c.y+u*c.z);
  let disc = qb*qb-qa*qc;
  let safe = select(qa,1e-9,abs(qa)<1e-9);
  let near = (-qb-sqrt(max(0,disc)))/safe;
  let cap = select(len,0.0,k>=0);
  let capHit = (cap-u)/select(k,1.0,abs(k)<1e-7);
  let plane = abs(k)>1e-7 && (qa<1e-9 || capHit>near);
  let s = select(near,capHit,plane);
  let p = start+rd*s;
  let h = u+k*s;
  let radial = p-a-t*h;
  let r2 = max(1e-8,c.x+h*(c.y+h*c.z));
  let width = pixelSize(-p.z)*f.pixels.w;
  let gap = select(disc/safe,r2-dot(radial,radial),plane);
  var cover = saturate(0.5+gap/(2*sqrt(r2)*width));
  if (!plane) { cover *= saturate(0.5+min(h,len-h)/width); }
  var n = select(radial-t*(0.5*c.y+c.z*h),select(t,-t,k>0),plane);
  if (!plane && c.z>0.05 && c.y<0) {
    // The neck of a bond touches its atoms without a crease, but there the turn of the surface changes at once, and a
    // highlight that crosses the joint would break. The normal leaves each atom at the rate it turned on the atom.
    let x = saturate(h/len);
    let wa = v.a.w;
    let wb = sqrt(c.x+len*(c.y+len*c.z));
    let turnA = atan2(-0.5*c.y,wa);
    let turnB = atan2(-0.5*c.y-c.z*len,wb);
    let rate = 0.6*len/vec2f(wa,wb);
    let s3 = x*x*(3-2*x);
    let turn = mix(turnA,turnB,s3)+x*(1-x)*(rate.x*(1-x)-rate.y*x);
    n = radial/sqrt(r2)*cos(turn)+t*sin(turn);
  }
  return Meet(p,n,cover,h);
}
@fragment fn cylinder(v:Vertex) -> Hit {
  let m = onRod(v);
  if (cutAway(m.p,v.attrs.w)) {
    let t = (v.b.xyz-v.a.xyz)/v.b.w;
    let q = ray(v.pos.xy)*section();
    let o = q-v.a.xyz;
    let h = dot(o,t);
    let away = o-t*h;
    if (h<0 || h>v.b.w || dot(away,away)>v.c.x) { discard; }
    return place(v.pos.xy,0.9999*q,vec3f(0,0,1),tint(u32(select(v.attrs.y,v.attrs.z,h>0.5*v.b.w))),0,FACE,1);
  }
  let slot = u32(select(v.attrs.y,v.attrs.z,m.h>0.5*v.b.w));
  return place(v.pos.xy,m.p,m.n,tint(slot),v.attrs.w,kindOf(slot,v.attrs.w),m.cover);
}
@fragment fn lampRod(v:Vertex) -> @builtin(frag_depth) f32 {
  let m = onRod(v);
  if (m.cover<0.5 || cutAway(m.p,v.attrs.w)) { discard; }
  return depthOf(m.p);
}

// The section of the backbone: a superellipse that is a circle where the band is as thick as it is wide.
@vertex fn sweep(@builtin(vertex_index) i:u32,
  @location(0) a:vec4f,@location(1) na:vec4f,@location(2) ta:vec4f,@location(3) da:vec4f,
  @location(4) b:vec4f,@location(5) nb:vec4f,@location(6) tb:vec4f,@location(7) db:vec4f) -> Skin {
  let end = (i&1u)==0u;
  let centre = select(a,b,end);
  let side = select(na,nb,end);
  let along = select(ta,tb,end);
  let rate = select(da,db,end);
  let p = eye(centre.xyz);
  let angle = 2*PI*f32((i/2u)%28u)/28;
  let cs = vec2f(cos(angle),sin(angle));
  let flat = saturate((centre.w/side.w-1)*0.7);
  let e = 1-0.46*flat;
  let unit = sign(cs)*pow(abs(cs),vec2f(e));
  // In front of the section the band narrows to a fine line and goes on: a chain that is out of the way has not ended.
  let k = select(1.0,spared(p),rate.w==0);
  let half = max(vec2f(centre.w,side.w)*k,vec2f(least(p)))+0.5*f.pixels.w*pixelSize(-p.z);
  let up = cross(along.xyz,side.xyz);
  let across = normalize(sign(cs)*pow(abs(cs),vec2f(2-e))/vec2f(centre.w,side.w));
  let run = vec2f(rate.x*unit.x-side.w*unit.y*rate.z,rate.y*unit.y+centre.w*unit.x*rate.z);
  let normal = normalize(side.xyz*across.x+up*across.y-along.xyz*dot(across,run));
  let at = eye(centre.xyz+side.xyz*half.x*unit.x+up*half.y*unit.y);
  return Skin(select(project(at),vec4f(2,2,2,1),hidden(rate.w)),vec4f(at,0),vec4f((f.view*vec4f(normal,0)).xyz,k),ta.w,rate.w);
}
// How much of a pixel at the rim of a smooth body it covers: the squared slope there falls to zero in proportion to distance.
fn rim(slope: f32) -> f32 {
  let q = slope*slope;
  return select(1.0,saturate(q/max(1e-7,fwidth(q))),f.pixels.w>0.4);
}
@fragment fn spline(v:Skin) -> Hit {
  let view = normalize(v.p.xyz);
  let slope = max(0,-dot(normalize(v.n.xyz),view));
  let line = 0.42*smoothstep(0.25,0.8,-v.p.z/max(0.1,f.cut.z));
  let whole = smoothstep(0.02,0.2,v.n.w);
  return place(v.pos.xy,v.p.xyz,v.n.xyz-view*max(0.02-slope,0),tint(u32(v.slot)),v.layer,SATIN,mix(line,rim(slope),whole));
}

// A solvent boundary is a solid. The section opens it, and the back of a face seen through the opening is the inside of the
// protein: the stencil marks it, and `face` notes that the plane of the cut lies in front (`section` in resolve.wgsl).
@vertex fn probe(@location(0) position:vec3f,@location(1) normal:vec3f,@builtin(instance_index) fine:u32) -> Skin {
  let p = eye(position);
  let n = (f.view*vec4f(normal,0)).xyz;
  return Skin(project(p),vec4f(p,1),vec4f(n,dot(n,p)),f32(fine),0);
}
// The surface comes on two grids: a fine one in a ball around the pocket and a coarse one around that. They overlap by a
// hair, so no gap opens between them.
fn elsewhere(v: Skin) -> bool {
  let beyond = distance(v.p.xyz,eye(f.region.xyz))-f.region.w;
  return select((beyond < -0.3),(beyond > 0),v.slot > 0);
}
@fragment fn solvent(v:Skin,@builtin(front_facing) front:bool) -> Hit {
  if (elsewhere(v)) { discard; }
  let n = normalize(select(-v.n.xyz,v.n.xyz,front));
  let cover = rim(max(0,-dot(n,normalize(v.p.xyz))));
  // The interpolated tangent planes estimate the sag of the smooth patch under each pixel, so the depth follows the
  // surface and not the triangle. The correction is zero at vertices and silhouettes, and none is made in a hollow, where
  // the smooth patch lies behind the triangle that shades it.
  let rayDir = v.p.xyz/-v.p.z;
  let slope = dot(v.n.xyz,rayDir);
  let sag = select(0.0,0.5*max(0,v.n.w-dot(v.n.xyz,v.p.xyz)),front);
  let shift = clamp(sag*sign(slope)/max(0.16,abs(slope)),-0.16,0.16);
  let p = v.p.xyz+rayDir*shift*smoothstep(0.04,0.26,abs(slope));
  if (readerDepth(p)<section()) { discard; }
  return place(v.pos.xy,p,n,tint(8),0,SATIN,select(1.0,max(cover,0.02),front));
}
@fragment fn lampSkin(v:Skin) {
  // The probe surface is cut; the band is left out where it has narrowed to a line.
  if (select((v.n.w<0.1),(readerDepth(v.p.xyz)<section() || elsewhere(v)),(v.p.w>0))) { discard; }
}
@vertex fn plane(@builtin(vertex_index) i:u32) -> @builtin(position) vec4f {
  return vec4f(corner(i),depthOf(vec3f(0,0,-section())),1);
}
@fragment fn face() -> @location(0) vec4f { return vec4f(0,0,0,0.5); }

// A contact dot is a small disc that lies on the atom it samples, so a field of them shows how the surface turns.
@vertex fn samplePoint(@builtin(vertex_index) i:u32,@location(0) at:vec3f,@location(1) normal:vec3f) -> Skin {
  let p = eye(at);
  let n = (f.view*vec4f(normal,0)).xyz;
  let side = normalize(cross(n,select(vec3f(0,1,0),vec3f(1,0,0),abs(n.y)>0.9)));
  let radius = max(f.quality.x,0.8*f.pixels.z*pixelSize(-p.z));
  let o = corner(i)*(1+pixelSize(-p.z)/radius);
  let q = p+radius*(side*o.x+cross(n,side)*o.y);
  return Skin(select(project(q),vec4f(2,2,2,1),spared(p)<=0 || n.z<-0.05),vec4f(q,o.x),vec4f(n,o.y),8,0);
}
@fragment fn disc(v:Skin) -> Hit {
  let r = length(vec2f(v.p.w,v.n.w));
  let cover = saturate(0.5+(1-r)/max(1e-4,fwidth(r)*f.pixels.w));
  return place(v.pos.xy,v.p.xyz,v.n.xyz,tint(8),0,SATIN,cover);
}
@vertex fn screen(@builtin(vertex_index) i:u32) -> @builtin(position) vec4f {
  return vec4f(corner(i),0,1);
}
@fragment fn faces(@builtin(position) p:vec4f) -> Hit {
  let o = unturned(-f.view[3].xyz)-f.box.xyz;
  let d = unturned(ray(p.xy));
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
