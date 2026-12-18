# Ligandry 2036 viewer

The viewer keeps the existing camera, scene builder, picking geometry, measurements, palette, SVG labels, focus order and input canvas. WebGL 2 draws the first interactive frame. On supported devices the viewer asynchronously compiles the [WebGPU pipelines](https://www.w3.org/TR/webgpu/), replays the same scene and places an inert drawing surface above that canvas. The stage exposes `data-renderer` and the second canvas exposes `data-presentation`. Look for `webgpu` and either `direct` or `copy`.

A one-pixel colour check detects compositors that cannot present the swap chain. In copy mode a private RGBA texture is transferred asynchronously to a 2D canvas. The transfer queue limits outstanding interactive frames and discards out-of-order completions. This costs extra bandwidth. Direct presentation keeps the pixels on the GPU. The swap chain receives a texture copy only after [mapping the fragment counters](https://www.w3.org/TR/webgpu/#dom-gpubuffer-getmappedrange) confirms a complete image. In copy mode the counters and the padded pixels share one transfer. The application never asks the user to change browser flags.

## Optical model

- The [WGSL](https://www.w3.org/TR/WGSL/) gather pass intersects spheres and finite rods and draws the same transported backbone sweeps as the GL path. Fragments carry eye-space distance and normal. The original coordinates and scientific colours remain the inputs. A wide key reflection and a narrow highlight respond to the apparent width of each feature. The search-box wire regains emphasis when edited.
- The nearest solid sample writes linear colour and a floating-point normal and distance. Translucent fragments are stored in per-sample linked lists, following the [WebGPU A-buffer example](https://webgpu.github.io/webgpu-samples/?sample=a-buffer). Each node holds a 32-bit distance, next index and four half floats.
- The second pass orders visible fragments front to back by distance with deterministic ties. It accumulates premultiplied radiance and remaining transmission in linear light. Solid geometry terminates visibility. The box edges retain the bench's deliberately dimmed through-object annotation. Transparent PNGs resolve coverage before conversion to straight-alpha sRGB.
- Short paired depth taps estimate contact darkening and a directional trace softens contact shadows at rest. A local approximation of [indirect light](https://www.iryoku.com/downloads/Practical-Realtime-Strategies-for-Accurate-Indirect-Occlusion.pdf) uses neighbour luminance to preserve the distinction between scientific colour classes. Screen-space visibility can miss hidden or off-screen blockers. These effects never contribute to a contact classification, a score or a distance.
- Interaction uses one sample per output pixel. A settled frame uses four samples up to 1,350,000 output pixels when the device dimensions permit it. Larger frames retain native sampling with the refined lighting pass. The viewer schedules no continuous convergence loop.

## Inspect a continuous surface

Choose **Surface → Probe surface** beside **Contact dots** and **van der Waals**. **Whole protein** and **Focus pocket** keep the same camera controls. In pocket view the foreground recedes through a soft section. The matte inside is the reverse side of the actual boundary. Selecting a different pose does not move the receptor, resample its surface or assign a score to the drawing.

- This is an approximate solvent-excluded surface. It uses the heavy atoms of the displayed receptor, the viewer's van der Waals radii and a 1.4 Å spherical probe. Water filtering, alternate locations and the unknown-element radius follow the existing reader and radius table. A closed void may hold a probe without a path from bulk solvent. The drawing cannot establish accessibility, surface area, chemistry, affinity or dynamics.
- A local worker constructs the surface only when requested. It clips each pair circle of expanded spheres against neighbouring caps, preserving exposed arc endpoints. Interior distance uses radial projections and samples spaced at most 0.4 grid units apart along exposed arcs. The zero level is one probe radius in from this boundary. The grid is fixed in receptor space at 0.12 to 0.64 Å. Small structures use finer sampling when the estimated arc work and grid size allow it. The actual spacing appears below the view. Features near or below that scale may merge, separate or disappear.
- A monotone cubic locates each edge crossing. A shared bilinear saddle decision connects ambiguous faces. Separate loops in a cell retain separate contours. Shading uses gradients and a bounded tangent-plane depth correction. A single pass redirects exceptional shading normals at sharp junctions towards the incident face hemispheres, leaving the sampled geometry unchanged. Neither the facets nor the control points can become atoms. A pointer ray checks the visible shell before returning a candidate. Keyboard selection and all quantitative measurements use the original atomic data.
- Both renderers consume one indexed mesh. Toggling off, replacing the receptor or unmounting the view cancels pending work. Changing the pose retains the mesh. Context recovery reuses its CPU copy. Over-budget or unavailable workers leave the original view in place and explain the available alternatives. Bounds include 120,000 input atoms, 4.8 million grid samples, 480,000 vertices and limits on crowded neighbourhoods.

The geometric model draws on [rolling-probe patches](https://cg.ivd.kit.edu/downloads/bcb10_147.pdf) and the [distance transform definition of molecular surfaces](https://pmc.ncbi.nlm.nih.gov/articles/PMC2779860/). The mesh uses the [asymptotic decider](https://graphics.stanford.edu/courses/cs164-10-spring/Handouts/paper_p83-nielson.pdf) for ambiguous shared faces. The depth correction takes inspiration from [Phong tessellation](https://www.cs.jhu.edu/~misha/ReadingSeminar/Papers/Boubekeur08.pdf). This implementation samples the boundary and estimates curvature. It is a visualization, with no analytical accuracy guarantee.

## Limits and recovery

WebGL 2 remains a prerequisite for the initial viewer and the recovery path. Unsupported WebGPU, software fallback adapters, startup in forced colours or a failed initialization retain the GL renderer. Device loss or a failed interactive frame replays the current scene on GL. GL retains its existing transparency approximation. There is no fixed layer count per pixel on WebGPU. Shared storage targets three nodes per sample across the image, subject to the device's storage binding limit and a small-frame minimum. Dense overlap increases resolve time. On overflow, the renderer divides the view into disjoint rectangles and retries using the same global rays, opaque neighbours and sample positions. The pool can then serve each rectangle in turn. If an 8 × 8 grid still cannot hold the fragments, the interactive renderer falls back or the export fails. A failed export must never be interpreted as a complete scientific image.

## Reproduce the checks

Start the normal local Vite server in `apps/web` using `npm run dev`. In a second terminal in that directory set `LIGANDRY_DEV_ORIGIN` to the local URL if it differs from `http://127.0.0.1:5173`. Set `LIGANDRY_CHROMIUM` to a local Chromium binary when using a non-default Playwright install. The following switches apply only to the disposable test process on Linux.

```bash
LIGANDRY_ANGLE=swiftshader node scripts/verify-webgpu.mjs
LIGANDRY_ANGLE=vulkan node scripts/verify-webgpu.mjs
export LIGANDRY_ANGLE=vulkan LIGANDRY_FRAMES=240
for renderer in webgl2 webgpu; do
  LIGANDRY_RENDERER="$renderer" node scripts/benchmark-viewer.mjs > "$renderer.json"
  LIGANDRY_RENDERER="$renderer" LIGANDRY_PROBE=1 node scripts/benchmark-viewer.mjs > "$renderer-probe.json"
done
LIGANDRY_POWER=low-power LIGANDRY_RENDERER=webgpu node scripts/benchmark-viewer.mjs > low-power.json
LIGANDRY_PACED=1 LIGANDRY_RENDERER=webgpu node scripts/benchmark-viewer.mjs > intervals.json
```

The transparency check uses synthetic primitives and an independent CPU compositing calculation. It checks all bytes after reversing draw order, opaque occlusion, transparent export, empty background and one device-loss notification. A dense 16-layer case forces a retry and checks the number of canvas updates and the displayed pixel. An odd-sized shaded frame with a depth discontinuity checks for seams across a forced 3 × 3 grid. The benchmark reports raw samples, adapter, renderer and test mode for three scenes and three viewport sizes. Synchronized WebGPU measurements wait for completion including any presentation copy. GL waits on a one-pixel readback. Different transfer costs limit direct comparison. Animation-frame intervals quantify browser cadence separately. Inspect the actual adapter on each machine. A low-power preference can select the same discrete GPU.

The probe benchmark uses the same renderer, frames, camera and structures with the pocket section enabled. It times CPU construction separately. GPU p95 excludes mesh creation and upload. For pacing, combine `LIGANDRY_PROBE=1` with `LIGANDRY_PACED=1`. CI exercises the surface switch, idle frame count, accessible labels, phone controls, context restoration and interrupted construction. The geometry tests include a single sphere, paired spheres with and without a neck, consistent winding, translation and occlusion on both sides of a cut.

## Workstation measurements

On the RTX 4090 with Chromium 156, Linux, Vulkan and copy presentation, 240 synchronized interaction frames per case gave the following p95 times in milliseconds.

| Scene | Receptor atoms | 640 × 400 | 1440 × 900 | 1920 × 1080 |
| --- | ---: | ---: | ---: | ---: |
| Helix | 241 | 3.1 | 4.2 | 5.0 |
| Medium | 3,600 | 3.0 | 4.8 | 8.4 |
| TR | 14,938 | 3.2 | 4.5 | 6.0 |

A second, animation-frame-paced run averaged 60 Hz in all nine cases. Completion p95 ranged from 3.1 to 8.4 ms. Browser frame intervals measured 16.7 ms at p95, right at the refresh limit. A result strictly below 16.7 ms is still unverified. WebGL 2 with a one-pixel synchronization read measured 0.5–1.4 ms at p95 in a separate 120-frame run.

The 16-layer centre pixel was RGBA (218, 123, 89, 255) on NVIDIA and SwiftShader, matching the CPU reference. Reversing the draw order changed zero bytes. A dense 16-layer image triggered a 2 × 2 retry and was presented once. The dense draw-order comparison and the lit tile seam check both changed zero bytes. Both power preferences selected NVIDIA Lovelace. An integrated GPU, sustained client rendering under competing compute loads and a direct hardware swap chain remain unqualified.

## Probe surface measurements

The same host and browser drew 240 synchronized frames for each view. The counts include a synthetic helix, a larger synthetic receptor and the bundled TR fixture. Geometry build times measure the worker algorithm in the benchmark, excluding message dispatch, module loading and upload.

| Scene | Grid (Å) | Triangles | Build (ms) | WebGPU p95 at 640 × 400 (ms) | 1440 × 900 | 1920 × 1080 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Helix | 0.24 | 171,246 | 319.5 | 4.0 | 5.1 | 6.3 |
| Medium | 0.40 | 897,566 | 1164.8 | 4.7 | 6.2 | 9.6 |
| TR | 0.64 | 445,972 | 776.8 | 3.5 | 5.9 | 8.3 |

WebGL 2 with a one-pixel synchronization read measured 1.9–3.7 ms across these probe views. A separate browser-paced WebGPU pass recorded 59.51–60.00 Hz with two intervals over 20 ms in 2,160 samples. A concurrent workload made a measurable difference. Under contention three of nine WebGPU cases exceeded the 16.7 ms completion target, with the TR view reaching 21.6 ms at 1080p. Neither a particular workstation nor a GPU memory floor guarantees a frame rate for an end user's browser.
