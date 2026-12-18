# Ligandry 2036 viewer

The viewer keeps the existing camera, scene builder, picking geometry, measurements, palette, SVG labels, focus order and input canvas. WebGL 2 draws the first interactive frame. On supported devices the viewer asynchronously compiles the [WebGPU pipelines](https://www.w3.org/TR/webgpu/), replays the same scene and places an inert drawing surface above that canvas. The stage exposes `data-renderer` and the second canvas exposes `data-presentation`. Look for `webgpu` and either `direct` or `copy`.

A one-pixel colour check detects compositors that cannot present the swap chain. In copy mode a private RGBA texture is transferred asynchronously to a 2D canvas. The transfer queue limits outstanding interactive frames and discards out-of-order completions. This costs extra bandwidth. Direct presentation keeps the pixels on the GPU. The swap chain receives a texture copy only after [mapping the fragment counters](https://www.w3.org/TR/webgpu/#dom-gpubuffer-getmappedrange) confirms a complete image. In copy mode the counters and the padded pixels share one transfer. The application never asks the user to change browser flags.

## Optical model

- The [WGSL](https://www.w3.org/TR/WGSL/) gather pass intersects spheres and finite rods and draws the same transported backbone sweeps as the GL path. Fragments carry eye-space distance and normal. The original coordinates and scientific colours remain the inputs. A wide key reflection and a narrow highlight respond to the apparent width of each feature. The search-box wire regains emphasis when edited.
- The nearest solid sample writes linear colour and a floating-point normal and distance. Translucent fragments are stored in per-sample linked lists, following the [WebGPU A-buffer example](https://webgpu.github.io/webgpu-samples/?sample=a-buffer). Each node holds a 32-bit distance, next index and four half floats.
- The second pass orders visible fragments front to back by distance with deterministic ties. It accumulates premultiplied radiance and remaining transmission in linear light. Solid geometry terminates visibility. The box edges retain the bench's deliberately dimmed through-object annotation. Transparent PNGs resolve coverage before conversion to straight-alpha sRGB.
- Short paired depth taps estimate contact darkening and a directional trace softens contact shadows at rest. A local approximation of [indirect light](https://www.iryoku.com/downloads/Practical-Realtime-Strategies-for-Accurate-Indirect-Occlusion.pdf) uses neighbour luminance to preserve the distinction between scientific colour classes. Screen-space visibility can miss hidden or off-screen blockers. These effects never contribute to a contact classification, a score or a distance.
- During manipulation each pixel receives a centred ray. On settling, the renderer evaluates four rays at offsets (−1, −3), (3, −1), (1, 3) and (−3, 1) in eighths of an output pixel. Each pass has its own opaque depth field and sorted transparent layers. The renderer reuses scratch storage at output resolution, adds premultiplied light and coverage in an RGBA16F texture, then converts the result to sRGB once. This works above the earlier 1.35 megapixel cut-off. No previous camera state or pose enters a sample. No further frames are scheduled while idle.
- Both renderers follow [changes in display density](https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio) even when the CSS size stays fixed. The canvas can use up to 4× on small displays. Resolution above 2× is limited to 2,073,600 pixels and 4,096 pixels on either axis. Larger canvases keep the prior 2× ceiling. A 325 × 256 CSS pixel view on a 3× display now uses 975 × 768 physical pixels.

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
export LIGANDRY_RENDERER=webgpu LIGANDRY_PROBE=1
LIGANDRY_REFINED=1 node scripts/benchmark-viewer.mjs > settled.json
export LIGANDRY_TR_1080P=1 LIGANDRY_FRAMES=3600
LIGANDRY_PACED=1 node scripts/benchmark-viewer.mjs > sustained.json
LIGANDRY_STREAM=1 node scripts/benchmark-viewer.mjs > streaming.json
# With an X display, also test the windowed Vulkan path.
LIGANDRY_HEADED=1 LIGANDRY_STREAM=1 node scripts/benchmark-viewer.mjs > windowed.json
```

The transparency check uses synthetic primitives and an independent CPU compositing calculation. It checks all bytes after reversing draw order, opaque occlusion, transparent export, empty background and one device-loss notification. A second calculation checks the alpha of a sphere at the four individual ray offsets. The test clears the scene and requires byte-identical output on replay. A dense 16-layer case forces a retry and checks the number of canvas updates and the displayed pixel. An odd-sized shaded frame with a depth discontinuity checks for seams across a forced 3 × 3 grid. The benchmark reports raw samples, adapter, renderer and test mode for three scenes and three viewport sizes. The harness isolates renderer modules from development shell reloads, waits for the test document to paint and aborts on context loss. Synchronized WebGPU measurements wait for completion including the presentation copy in copy mode. The synchronized loop verifies every presentation and waits for the final direct swap-chain copy to complete. It cannot measure physical display scanout. GL waits on a one-pixel readback. Different transfer costs limit direct comparison. Animation-frame intervals quantify browser cadence separately. Inspect the actual adapter on each machine. A low-power preference can select the same discrete GPU.

The probe benchmark uses the same renderer, frames, camera and structures with the pocket section enabled. It times CPU construction separately. GPU p95 excludes mesh creation and upload. For pacing, combine `LIGANDRY_PROBE=1` with `LIGANDRY_PACED=1`. CI exercises the surface switch, idle frame count, accessible labels, phone controls, context restoration and interrupted construction. The geometry tests include a single sphere, paired spheres with and without a neck, consistent winding, translation and occlusion on both sides of a cut.

The streaming test runs at the browser’s animation-frame cadence. It preserves the viewer’s normal limit of three in-flight frames. It records time to canvas submission, including the CPU copy on the copy path. In direct mode the final GPU copy can still be in flight. The report separates submissions delayed by back pressure, superseded images and distinct canvas changes observed at frame boundaries. It records a null duration for a missed presentation. Check the counts alongside the timings. Use a fresh profile and record the actual adapter, driver, browser, presentation mode, concurrent load and display configuration.

## Workstation measurements

On an RTX 4090 with Chromium 156, Linux and Vulkan copy presentation, each entry below is p95 in milliseconds for 240 synchronized draws. The settled column repeats the moving camera sequence with all four rays per image to measure refinement cost. In use only the last view needs that work.

| Scene | Atoms | Backbone at 640 × 400 | 1440 × 900 | 1920 × 1080 | Probe at 640 × 400 | 1440 × 900 | 1920 × 1080 | Settled probe at 1920 × 1080 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Helix | 241 | 2.9 | 4.4 | 6.2 | 3.3 | 5.6 | 7.7 | 8.8 |
| Medium | 3,600 | 5.0 | 5.7 | 10.0 | 3.2 | 6.4 | 8.0 | 10.4 |
| TR | 14,938 | 3.9 | 8.4 | 10.6 | 3.1 | 5.3 | 8.0 | 14.2 |

The two synthetic scenes and bundled TR fixture respectively produced 171,246, 897,566 and 445,972 triangles at 0.24, 0.40 and 0.64 Å spacing. The probe kernel ran in 304, 1,091 and 727 ms, excluding message dispatch, module loading and upload. WebGL 2 with one-pixel synchronization measured 0.9–1.9 ms at p95 across the nine probe views.

At 975 × 768, the explicitly allocated WebGPU targets, heads and node storage for a settled image dropped from 219.4 to 62.8 MiB. At 1440 × 900 they dropped from 286.2 to 108.8 MiB. These estimates count the actual allocation dimensions and the adapter’s storage cap. They exclude driver allocations, meshes, uniforms, display and staging copies. The new four-ray resolve costs more work at large sizes that previously used one ray.

### Sustained rotation

These are separate runs of the TR probe at 1920 × 1080. Each used 12 warm-up frames and 3,600 measured presentations. The synchronized test serializes the draws. The client’s graphics device renders the view, independent of the device selected for the compute job.

| GPU | Chromium | Presentation | Completion p95 (ms) | Frame interval p95 (ms) | Browser Hz | Intervals over 20 ms |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| RTX 4070 Ti | 158 | Copy | 10.7 | 16.8 | 60.00 | 0 |
| RTX A5500 | 145 | Copy | 9.6 | 16.7 | 60.00 | 0 |
| RTX 4090 | 156 | Copy | 10.6 | 16.7 | 60.00 | 0 |
| RTX 4090 | 156 | Direct, Xvfb | 23.9 | 33.4 | 50.41 | 647 |

With ordinary asynchronous interaction on that windowed Vulkan path, all 3,600 frames reached the canvas. Submission took 13.4 ms at p95. The browser ran at 59.97 Hz with 3,556 distinct updates observed at frame boundaries (59.24 per second). Frame intervals were 16.7 ms at p95. A second synchronized direct run with competing compute work reached 51.50 Hz and 21.4 ms completion p95. An earlier copy-mode contention test reached 21.6 ms. The display stacks, machines and workloads differ, so these numbers cannot rank GPUs or establish a guaranteed frame rate. The strict sub-16.7 ms frame interval target remains open. All measured hardware adapters were discrete, including the low-power request. Xvfb exercises the hardware swap chain without verifying a physical monitor.

### Transparency checks

The 16-layer centre pixel was RGBA (218, 123, 89, 255) on NVIDIA copy and direct paths and SwiftShader, matching the CPU reference. Reversing draw order changed zero bytes. A dense 16-layer image triggered a 2 × 2 retry and was presented once. The dense draw-order comparison and the lit 3 × 3 seam check both changed zero bytes. All 140 partially covered pixels in the silhouette check matched the independent calculation within one alpha level out of 255. The scene replay was byte-identical.
