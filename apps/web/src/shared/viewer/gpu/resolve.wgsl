@group(1) @binding(0) var colour: texture_2d<f32>;
@group(1) @binding(1) var normal: texture_2d<f32>;
@group(1) @binding(2) var depth: texture_depth_2d;
@group(1) @binding(3) var haze: texture_2d<f32>;

struct Surface { colour: vec3f, kind: f32, n: vec3f, distance: f32, cut: bool }
// The distance of the nearest solid along the axis of the view, or nothing.
fn distanceAt(xy: vec2i) -> f32 {
  let d = textureLoad(depth,xy,0);
  return select(f.proj[3].z/(2*d-1+f.proj[2].z),0.0,d>=1);
}
fn surfaceAt(xy: vec2i) -> Surface {
  let distance = distanceAt(xy);
  let c = textureLoad(colour,xy,0);
  let kind = u32(c.a*8+0.5);
  return Surface(c.rgb,f32(kind&3),unfolded(textureLoad(normal,xy,0).xy),distance,kind>3);
}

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
  // The stage is a shallow well under the key light: a little brighter towards it, and falling away at the far corners.
  let wash = 1-smoothstep(0,1.15,length(q-vec2f(-0.23,0.28)));
  let v = smoothstep(0.35,1.1,length(q));
  return linear(mix(major+(tint(34)-base)*0.54*wash,base*(1-mix(0.05,0.24,f.light.w)),0.9*v));
}

// How open a point is to the sky, from the depths around it (visibility bitmasks: Therrien, Levesque and Gilet 2023). Every
// sample hides the sector between its front and its back, so the light passes behind a thin bond as it should. A quarter
// of the pixels is enough: the pattern of the directions repeats every four, and `soften` averages exactly one period.
fn sector(a: f32, b: f32) -> u32 {
  let first = u32(clamp(a,0.0,1.0)*32+0.5);
  let end = u32(clamp(b,0.0,1.0)*32+0.5);
  let count = end-min(first,end);
  return select((0xffffffffu>>(32-min(count,32)))<<min(first,31u),0u,count==0);
}
@fragment fn occlude(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let cell = vec2i(at.xy);
  let xy = min(cell*2,vec2i(f.pixels.xy)-1);
  let distance = distanceAt(xy);
  if (distance<=0 || f.quality.w>0) { return vec4f(1,0,0,0); }
  let n = unfolded(textureLoad(normal,xy,0).xy);
  let centre = vec2f(xy)+0.5;
  let p = ray(centre)*distance;
  let v = normalize(-p);
  let px = pixelSize(distance);
  let reach = f.quality.z;
  let radius = clamp(reach/px,6.0,0.28*f.pixels.y);
  let order = vec4u(0,2,3,1);
  let id = u32(cell.x&3)+4*u32(cell.y&3);
  let turn = (f32((id*7+u32(f.turn.x)*5)%16)+0.5)/16;
  let start = (f32((id*11+order[u32(f.turn.x)%4]*4)%16)+0.5)/16;
  var open = 0.0;
  for (var s=0; s<2; s++) {
    let phi = (f32(s)+turn)*PI/2;
    let go = vec2f(cos(phi),sin(phi));
    let d = vec3f(go.x,-go.y,0);
    let level = d-v*dot(d,v);
    let axis = normalize(cross(d,v));
    let flat = n-axis*dot(n,axis);
    let weight = length(flat);
    let tilt = sign(dot(level,flat))*acos(clamp(dot(flat,v)/max(weight,1e-4),-1,1));
    var mask = 0u;
    for (var i=0; i<12; i++) {
      let side = select(-1.0,1.0,(i&1)==0);
      let t = (f32(i/2)+start)/6;
      let tap = centre+side*go*max(1.5,radius*t*t);
      if (any(tap<vec2f(0)) || any(tap>=f.pixels.xy)) { continue; }
      let other = distanceAt(vec2i(tap));
      if (other<=0) { continue; }
      let q = ray(floor(tap)+0.5)*other-p;
      let far = dot(q,q);
      if (far>reach*reach || far<1e-6) { continue; }
      let back = q-v*f.turn.w;
      let front = side*acos(clamp(dot(q,v)*inverseSqrt(far),-1,1))-tilt;
      let rear = side*acos(clamp(dot(back,v)*inverseSqrt(dot(back,back)),-1,1))-tilt;
      let two = 0.5+0.5*sin(clamp(vec2f(front,rear),vec2f(-PI/2),vec2f(PI/2)));
      mask |= sector(min(two.x,two.y),max(two.x,two.y));
    }
    open += weight*(1-f32(countOneBits(mask))/32)+(1-weight);
  }
  return vec4f(open/2,distance,0,0);
}
@fragment fn soften(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let xy = vec2i(at.xy);
  let g = textureLoad(haze,xy,0);
  if (g.y<=0) { return g; }
  let far = vec2i(textureDimensions(haze))-1;
  var sum = 0.0;
  var weight = 0.0;
  for (var i=0; i<25; i++) {
    let o = vec2i(i%5-2,i/5-2);
    let h = textureLoad(haze,clamp(xy+o,vec2i(0),far),0);
    let share = select(1.0,0.5,abs(o.x)==2)*select(1.0,0.5,abs(o.y)==2);
    let w = share*select(0.0,1-smoothstep(0.35,0.9,abs(h.y-g.y)),h.y>0);
    sum += w*h.x;
    weight += w;
  }
  return vec4f(select(g.x,sum/weight,weight>0),g.y,0,0);
}
fn openness(pos: vec2f, distance: f32) -> f32 {
  let q = pos*0.5-0.25;
  let far = vec2i(textureDimensions(haze))-1;
  let base = vec2i(floor(q));
  let part = fract(q);
  var sum = 0.0;
  var weight = 0.0;
  for (var i=0; i<4; i++) {
    let c = vec2i(i&1,i>>1);
    let h = textureLoad(haze,clamp(base+c,vec2i(0),far),0);
    let b = mix(1-part,part,vec2f(c));
    let w = (b.x*b.y+0.01)*select(0.0,1/(0.02+abs(h.y-distance)),h.y>0);
    sum += w*h.x;
    weight += w;
  }
  return select(1.0,sum/weight,weight>0);
}

// The cut through a solid protein is a polished section through clear resin: what lies just behind the plane shows through
// it and fades with the distance the light travels in the resin. Fine lines on the plane mark every angstrom of depth
// below the surface of the protein, like the contours of a chart.
fn depthIn(map: texture_3d<f32>, grid: vec4f, p: vec3f) -> f32 {
  let size = vec3f(textureDimensions(map));
  // A cubic B-spline of the grid in eight readings (Sigg and Hadwiger 2005), so that the lines have no corners at its cells.
  let q = (p-grid.xyz)/grid.w;
  let i = floor(q);
  let t = q-i;
  let o = 1-t;
  let w0 = o*o*o/6;
  let w1 = 2.0/3-0.5*t*t*(2-t);
  let w3 = t*t*t/6;
  let g0 = w0+w1;
  let low = (i-0.5+w1/g0)/size;
  let high = (i+1.5+w3/(1-g0))/size;
  var sum = 0.0;
  for (var k=0; k<8; k++) {
    let up = vec3<bool>((k&1)!=0,(k&2)!=0,(k&4)!=0);
    let w = select(g0,1-g0,up);
    sum += w.x*w.y*w.z*textureSampleLevel(map,smoothly,select(low,high,up),0).r;
  }
  return (sum*255-50)/36;
}
fn below(p: vec3f) -> f32 {
  // The finer surface knows only what lies inside its ball. Where the nearest surface of the whole one lies outside it, the finer
  // field reports a depth that is too great, and that is always a depth beyond the ball's edge. So it is trusted as far as
  // its depth falls short of the edge by half an angstrom, and the whole one is trusted for the rest.
  let reach = f.region.w-distance(p,f.region.xyz);
  if (reach<=0) { return depthIn(depths,f.field,p); }
  let fine = depthIn(closerDepths,f.closer,p);
  let trust = smoothstep(0,1,reach-abs(fine)-0.5);
  if (trust>=1) { return fine; }
  return mix(depthIn(depths,f.field,p),fine,trust);
}
// How deep below the surface the plane of the cut is at a pixel.
fn cutDepth(r: vec3f) -> f32 { return below(unturned(r*section()-f.view[3].xyz)); }
fn cutFace(r: vec3f, d: f32, behind: vec3f, far: f32) -> vec3f {
  let q = r*section();
  let tone = shade(mix(tint(0),tint(8),mix(0.22,0.34,f.light.w)),FACE,q,vec3f(0,0,1),1);
  let through = exp(-(far-section())*length(r)/1.1);
  let px = pixelSize(section());
  let e = max(px,0.05)/section();
  let slope = max(0.05,length(vec2f(cutDepth(r+vec3f(e,0,0))-d,cutDepth(r+vec3f(0,e,0))-d))/(e*section()));
  let level = round(d);
  let away = abs(d-level)/slope/px;
  let ink = 0.5*saturate((0.5*f.pixels.z-away)/max(f.pixels.w,0.02)+0.5)*smoothstep(0.12,0.4,slope)*exp(-0.3*(level-1))*f32(level>0 && level<6);
  return mix(mix(tone,behind,through),linear(tint(3)),max(ink,outline(d/slope/px)));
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
  let pos = vec2f(xy)+0.5;
  let g = surfaceAt(vec2i(xy));
  var color: vec3f;
  var opaque = 1e25;
  if (g.distance>0) {
    opaque = g.distance;
    let open = select(openness(pos,g.distance),1.0,f.sample.w==1 || f.quality.w>0);
    color = veiled(shade(g.colour,g.kind,ray(pos)*g.distance,g.n,open),g.distance);
    if (g.cut) {
      // At an outline that covers a part of a pixel, the back of the surface shows too, in the open: that is no cut.
      let d = cutDepth(ray(pos));
      if (d>-0.3) {
        color = cutFace(ray(pos),d,color,g.distance);
        opaque = section();
      }
    }
  } else {
    color = backdrop(pos+f.sample.xy);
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
  if (f.quality.y<0 && g.distance==0) { return vec4f(sum,1-transmission); }
  return vec4f(sum+transmission*color,1);
}
// To the display's own colour space, with less than one step of still, ordered noise: a soft gradient never shows a band.
fn display(c: vec4f, at: vec2f) -> vec4f {
  let noise = fract(52.9829189*fract(dot(floor(at),vec2f(0.06711056,0.00583715))))-0.5;
  return vec4f(srgb(saturate(c.rgb/max(c.a,1e-6)))+noise/255*max(0.0,f.quality.y)*(1-f.quality.w),c.a);
}
@group(2) @binding(0) var kept: texture_2d<f32>;
// One more picture in the mean of a settled frame. The half floats of the mean are rounded here, at random and without
// bias, because the hardware may cut them instead and a hundred cuts would darken the picture.
@fragment fn integrate(@builtin(position) p:vec4f) -> @location(0) vec4f {
  let before = textureLoad(kept,vec2i(p.xy),0);
  if (atomicLoad(&lists.count)>arrayLength(&nodes)) { return before; }
  let mean = mix(before,resolveAt(vec2u(p.xy)),f.turn.y);
  let noise = fract(52.9829189*fract(dot(floor(p.xy)+5.588238*(f.turn.x+1),vec2f(0.06711056,0.00583715))));
  let step = exp2(floor(log2(max(mean,vec4f(1e-4))))-10);
  return floor(mean/step+noise)*step;
}
@fragment fn finish(@builtin(position) p:vec4f) -> @location(0) vec4f {
  return display(textureLoad(kept,vec2i(p.xy),0),p.xy);
}

// A frame in motion reaches the display in the queue submission that drew
// it. The fragment counts are judged here, on the GPU: a pass that outgrew
// its storage shows the picture already on screen instead, whole. Every
// frame writes the display and the copy kept for the frame after it.
@group(2) @binding(1) var bilinear: sampler;
@group(2) @binding(2) var draft: texture_2d<f32>;
@group(2) @binding(3) var<storage,read> tally: array<u32>;
struct Shown { @location(0) canvas: vec4f, @location(1) keep: vec4f }
fn previous(p: vec4f) -> vec4f {
  return textureSampleLevel(kept,bilinear,p.xy/f.pixels.xy,0);
}
@fragment fn resolve(@builtin(position) p:vec4f) -> @location(0) vec4f {
  if (atomicLoad(&lists.count)>arrayLength(&nodes)) { return vec4f(0); }
  return display(resolveAt(vec2u(p.xy)),p.xy);
}
@fragment fn direct(@builtin(position) p:vec4f) -> Shown {
  var c: vec4f;
  if (atomicLoad(&lists.count)>arrayLength(&nodes)) { c = previous(p); }
  else { c = display(resolveAt(vec2u(p.xy)),p.xy); }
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
