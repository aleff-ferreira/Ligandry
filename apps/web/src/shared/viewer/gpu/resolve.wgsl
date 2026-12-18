@group(1) @binding(0) var lit: texture_2d<f32>;
@group(1) @binding(1) var geometry: texture_2d<f32>;

fn grid(p: vec2f, step: f32) -> f32 {
  let d = abs(fract(p/step-0.5)-0.5)*step;
  return 1-smoothstep(0,1,min(d.x,d.y));
}
fn backdrop(pos: vec2f) -> vec3f {
  let base = tint(0);
  if (f.quality.y==0 || f.quality.w>0) { return linear(base); }
  let p = vec2f(pos.x,f.pixels.y-pos.y);
  let q = (p-f.pixels.xy*0.5)/f.pixels.y;
  let step = 32*f.pixels.z;
  let minor = mix(base,tint(33),grid(p,step));
  let major = mix(minor,tint(34),grid(p,5*step));
  let wash = 1-smoothstep(0,1.15,length(q-vec2f(-0.23,0.28)));
  let v = smoothstep(0.35,1.1,length(q));
  return linear(mix(major+(tint(34)-base)*0.54*wash,base*(1-mix(0.05,0.24,f.light.w)),0.9*v));
}

// Trace the short segment towards the broad overhead source. The projected
// footprint grows with distance, turning point occluders into a penumbra.
// Only nearby visible depth is evidence of a blocker. Off-screen taps are open.
fn shadow(origin:vec3f, n:vec3f, px:f32) -> f32 {
  let l = normalize(vec3f(-0.46,0.74,0.62));
  let facing = dot(n,l);
  if (facing<=0 || f.quality.z==0) { return 0; }
  let start = origin+n*max(0.016,px*1.4);
  let side = vec3f(0.85,0.53,0.0);
  var blocked = vec3f(0);
  for (var i=1; i<=10; i++) {
    let t = f32(i)*0.1;
    let distance = t*(0.54+2.6*t);
    let p = start+l*distance;
    let uv = (vec2f(f.proj[0].x,-f.proj[1].y)/(-p.z)*p.xy+1)*0.5;
    let footprint = side.xy*vec2f(1,-1)*(0.10*distance/px);
    let pixel = uv*f.pixels.xy-offsetPx();
    for (var j=0; j<3; j++) {
      let tap = pixel+footprint*(f32(j)-1);
      if (any(tap<vec2f(0)) || any(tap>=f.pixels.xy)) { continue; }
      let z = textureLoad(geometry,vec2i(tap),0).w;
      let dz = -p.z-z;
      let value = smoothstep(0.025+px,0.12+t*0.17+px,dz)*(1-smoothstep(0.38,1.85,dz));
      blocked[j] += value*(1-0.45*t*t);
    }
  }
  return (1-exp(-0.42*dot(blocked,vec3f(0.3,0.4,0.3))))*smoothstep(0,0.48,facing);
}

// Fixed, paired taps in molecular units. Reject distant silhouettes and the
// current tangent plane. A broad, directional term shadows the studio key.
fn contact(xy:vec2i, pos:vec2f, g:vec4f) -> f32 {
  if (f.quality.w>0) { return 1; }
  let n = normalize(g.xyz);
  let origin = ray(pos)*g.w;
  let px = pixelSize(g.w);
  var axis = vec2f(0.76822,0.64018);
  var occ = 0.0;
  var reflected = 0.0;
  // A near-field estimate in angstroms. Reuse the same samples for a
  // neutral diffuse return from facing surfaces. Only luminance travels
  // between atoms, so a nearby element cannot stain a scientific colour.
  let fine = f.quality.z>0;
  let steps = select(4,12,fine);
  let radius = min(64*f.pixels.z,3.0/px);
  for (var i=0; i<steps; i++) {
    let t = (f32(i)+0.65)/f32(steps);
    let offset = vec2i(round(axis*max(1.4,radius*t*t)));
    for (var side=-1; side<=1; side+=2) {
      let delta = side*offset;
      let sampleXY = xy+delta;
      if (any(sampleXY<vec2i(0)) || any(sampleXY>=vec2i(f.pixels.xy))) { continue; }
      let other = textureLoad(geometry,sampleXY,0);
      if (other.w<=0 || abs(other.w-g.w)>=3.2) { continue; }
      let d = ray(pos+vec2f(delta))*other.w-origin;
      let dir = d*inverseSqrt(max(1e-8,dot(d,d)));
      let key = saturate(dot(dir,vec3f(-0.43,0.72,0.54)));
      let angle = saturate(dot(n,dir)-0.055);
      let weight = angle*(1-smoothstep(0.22,3.2,length(d)));
      occ += weight*(0.92+0.48*key);
      if (fine && weight>0) {
        let facing = saturate(dot(-dir,other.xyz));
        let light = textureLoad(lit,sampleXY,0).rgb;
        reflected += weight*facing*saturate(dot(light,vec3f(0.2126,0.7152,0.0722)));
      }
    }
    axis = mat2x2f(-0.737369,0.67549,-0.67549,-0.737369)*axis;
  }
  let visibility = max(0.16,exp(-6.45*occ/(2*f32(steps))));
  let indirect = 0.48*reflected/max(occ,0.001)*(1-visibility);
  return min(1,visibility*(1-0.72*shadow(origin,n,px))+indirect);
}

// Sort only covered samples. A key includes colour and opacity for a stable
// tie-break at equal depth. The address only orders identical fragments.
fn before(a:vec4u,b:vec4u) -> bool {
  if (a.x!=b.x) { return a.x<b.x; }
  if (a.y!=b.y) { return a.y<b.y; }
  if (a.z!=b.z) { return a.z<b.z; }
  return a.w<b.w;
}
fn resolveAt(xy: vec2u) -> vec4f {
  let coord = vec2i(xy);
  let pos = vec2f(xy)+0.5;
  let g = textureLoad(geometry,coord,0);
  var color: vec3f;
  var opaque = 1e25;
  if (g.w>0) {
    opaque = g.w;
    color = textureLoad(lit,coord,0).rgb*contact(coord,pos,g);
  } else {
    color = backdrop(pos+offsetPx());
  }
  let head = atomicLoad(&lists.heads[address(xy)]);
  var last = vec4u(0);
  var transmission = 1.0;
  var sum = vec3f(0);
  // No fixed K, stochastic coverage, weighted blending or quantised depth bins.
  // Traverse short lists in place instead of allocating a per-pixel sort array.
  while (head!=0u && transmission>0) {
    var best = vec4u(0xffffffffu);
    var cur = head;
    var chosen = 0u;
    var count = 0u;
    while (cur!=0u) {
      let s = nodes[cur-1u];
      if (s.distance<opaque) {
        let key = vec4u(bitcast<u32>(abs(s.distance)),s.rg,s.ba,cur);
        if (before(last,key)) {
          count++;
          if (before(key,best)) { chosen=cur; best=key; }
        }
      }
      cur = s.next;
    }
    if (chosen==0u) { break; }
    let item = nodes[chosen-1u];
    let rgba = vec4f(unpack2x16float(item.rg),unpack2x16float(item.ba));
    let alpha = select(rgba.a,0.3*rgba.a,-item.distance>=opaque);
    sum += transmission*alpha*rgba.rgb;
    transmission *= 1-alpha;
    if (count==1u) { break; }
    last = best;
  }
  if (f.quality.y<0 && g.w==0) { return vec4f(sum,1-transmission); }
  return vec4f(sum+transmission*color,1);
}
// Integrate premultiplied light and coverage before converting to the
// presentation colour space. An incomplete pass is never published.
fn display(c: vec4f) -> vec4f {
  return vec4f(srgb(saturate(c.rgb/max(c.a,1e-6))),c.a);
}
@fragment fn resolve(@builtin(position) p:vec4f) -> @location(0) vec4f {
  if (atomicLoad(&lists.count)>arrayLength(&nodes)) { return vec4f(0); }
  let c = resolveAt(vec2u(p.xy));
  if (f.pixels.w>0) { return c*0.25; }
  return display(c);
}
@fragment fn finish(@builtin(position) p:vec4f) -> @location(0) vec4f {
  return display(textureLoad(lit,vec2i(p.xy),0));
}

// A frame in motion reaches the display in the queue submission that drew
// it. The fragment counts are judged here, on the GPU: a pass that outgrew
// its storage shows the picture already on screen instead, whole. Every
// frame writes the display and the copy kept for the frame after it.
@group(2) @binding(0) var kept: texture_2d<f32>;
@group(2) @binding(1) var bilinear: sampler;
@group(2) @binding(2) var draft: texture_2d<f32>;
@group(2) @binding(3) var<storage,read> tally: array<u32>;
struct Shown { @location(0) canvas: vec4f, @location(1) keep: vec4f }
fn previous(p: vec4f) -> vec4f {
  return textureSampleLevel(kept,bilinear,p.xy/f.pixels.xy,0);
}
@fragment fn direct(@builtin(position) p:vec4f) -> Shown {
  var c: vec4f;
  if (atomicLoad(&lists.count)>arrayLength(&nodes)) { c = previous(p); }
  else { c = display(resolveAt(vec2u(p.xy))); }
  return Shown(c,c);
}
// A view resolved in tiles is whole only if every tile was. The first word
// of the tally is the capacity; one count for each tile follows it.
struct Verdict { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) whole: u32 }
@vertex fn judge(@builtin(vertex_index) i:u32) -> Verdict {
  var whole = 1u;
  for (var k=1u; k<arrayLength(&tally); k++) {
    if (tally[k]>tally[0]) { whole = 0u; }
  }
  return Verdict(vec4f(corner(i),0,1),whole);
}
@fragment fn gate(v:Verdict) -> Shown {
  var c: vec4f;
  if (v.whole==0u) { c = previous(v.pos); }
  else { c = textureLoad(draft,vec2i(v.pos.xy),0); }
  return Shown(c,c);
}
