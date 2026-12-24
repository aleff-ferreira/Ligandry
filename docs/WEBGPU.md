# Ligandry 2036 viewer

The viewer keeps the existing camera, scene builder, picking geometry, measurements, palette, SVG labels, focus order and input canvas. WebGL 2 draws the first interactive frame. On supported devices the viewer asynchronously compiles the [WebGPU pipelines](https://www.w3.org/TR/webgpu/), replays the same scene and places an inert drawing surface above that canvas. The stage exposes `data-renderer` and the second canvas exposes `data-presentation`. Look for `webgpu` and either `direct` or `copy`.

A one-pixel colour check detects compositors that cannot present the swap chain. In copy mode a private RGBA texture is transferred asynchronously to a 2D canvas. The transfer queue limits outstanding interactive frames and discards out-of-order completions. This costs extra bandwidth. In copy mode the counters and the padded pixels share one transfer. Direct presentation keeps the pixels on the GPU. A frame in motion is drawn and written to the swap chain by one queue submission, inside its animation frame. The GPU itself judges the fragment counters in that submission. A frame whose storage overflowed shows the picture already on screen, so an incomplete pass never becomes visible. The counters are [mapped](https://www.w3.org/TR/webgpu/#dom-gpubuffer-getmappedrange) afterwards to size the tiles of later frames and to redraw a view that was held back. A settled picture is still checked on the CPU before the swap chain receives its copy. The application never asks the user to change browser flags.

## Optical model

- The [WGSL](https://www.w3.org/TR/WGSL/) gather pass intersects spheres and finite rods in the fragment stage and draws the backbone as one seamless ribbon: pairs of frames (the centre and half width, the direction of the width and half the thickness, the tangent and the colour slot, the two slopes of the widening, the twist and the layer; `ribbon.ts`) are swept in the vertex stage along a curve that passes through every C-alpha, so that the normals are those of the smooth surface and not of the steps it is drawn with. A round tube on a coil, a slender band on a helix (its width along the axis) and on a strand (ending in an arrowhead): the classes come from the backbone's hydrogen bonds by the criterion of [Kabsch and Sander (Biopolymers 22, 1983)](https://doi.org/10.1002/bip.360221211), and from C-alpha distances where a file has no other backbone atom. The WebGL 2 path draws the same frames with the same shapes and the same light (`gl/shaders.ts`). Fragments carry eye-space distance and normal. The original coordinates and scientific colours remain the inputs. The edge of a mesh takes its coverage analytically, with no screen-space filter. The search-box wire regains emphasis when edited.
- The nearest solid sample writes linear colour and a floating-point normal and distance. Translucent fragments are stored in per-sample linked lists, following the [WebGPU A-buffer example](https://webgpu.github.io/webgpu-samples/?sample=a-buffer). Each node holds a 32-bit distance, next index and four half floats.
- The second pass orders visible fragments front to back by distance with deterministic ties. It accumulates premultiplied radiance and remaining transmission in linear light. Solid geometry terminates visibility. The box edges retain the bench's deliberately dimmed through-object annotation. Transparent PNGs resolve coverage before conversion to straight-alpha sRGB.
- **One light, all of it white** (`gpu/light.ts`; the same numbers are in `bench.wgsl` and `gl/shaders.ts`, and a test keeps the interface's lamp equal to them). A key of angular radius 0.21 rad above the reader's left shoulder, and a sky around the scene whose radiance leans towards the reader (`SKY_LEAN` 0.78): a surface that faces the light in the open shows exactly its palette colour, in either theme. Both stay with the reader while the molecule turns. The light adds no colour (no tinted lamp, no bloom), so a colour encoding reads the same lit and in shade (UX_SPEC L12), and under forced colours there is no shading and no fog at all. The body is satin (roughness 0.17), the ligand's enamel (0.115), a metal takes its own colour for its specular response; the sky is mirrored at the edge of a round body (a Fresnel term). What lies far behind the focus moves towards the colour of the stage by equal steps for the eye in both themes.
- **Shadows and openness, in motion and at rest.** A frame in motion estimates both: the key's shadow from a depth map of 640 × 640 texels read through a nine-tap tent, and the openness of the sky from a half-size visibility bitmask (`resolve.wgsl`; [Therrien, Levesque and Gilet 2023](https://arxiv.org/abs/2301.11376), whose bitmask replaces the two horizon angles of [Jimenez et al. 2016](https://research.activision.com/publications/archives/practical-real-time-strategies-for-accurate-indirect-occlusion)). A settled frame is the mean of 136 pictures: the first 8 carry the estimate of the frame in motion, so that nothing jumps when the view stops, and the other 128 are exact, each lit from one point of the key and one direction of the sky, with a depth map of 1,536 × 1,536 texels from each: the accumulation of [Haeberli and Akeley (SIGGRAPH 1990)](https://www.microsoft.com/en-us/research/publication/the-accumulation-buffer-hardware-support-for-high-quality-rendering/). The directions of the sky come in balanced sets of 16, each spread over the sphere with the density of its radiance, and the light is right after any one of them; a GPU still at work after six seconds stops at the end of a set, with two at least. At rest, after the last picture, the renderer does no work. None of this enters a contact classification, a score or a distance.
- **A clear section through the resin.** With a molecular surface on show and a pose in the pocket, one plane through the pocket cuts the surface, its atoms and its sticks. Behind the cut the protein is drawn as it is, in the stage's colours, and the side chains are visible; on the cut itself the depth below the surface is drawn as fine lines at every ångström from one to five. The depth comes from a field on the grid of the surface read with a cubic B-spline in eight texture lookups ([Sigg and Hadwiger, GPU Gems 2, chapter 20](https://developer.nvidia.com/gpugems/gpugems2/part-iii-high-quality-rendering/chapter-20-fast-third-order-texture-filtering)), so that no line has a corner at a cell. Around the pocket a second, finer surface is computed when the whole one is coarser than 0.35 Å (a ball of 16 Å on a grid of 0.28 Å), and its field is trusted only where its own depth falls short of the edge of the ball by half an ångström: beyond that the nearest surface may lie outside the ball, which the finer surface did not see, and the whole one is used.
- During manipulation each pixel receives a centred ray. A settled picture is made of the 136 pictures above, each with its own place in the pixel (a Gaussian of 0.44 pixel), added as premultiplied light and coverage in an RGBA16F texture at output resolution and converted to sRGB once, with less than one step of still, ordered noise so that a soft gradient shows no band. No previous camera state or pose enters a sample. The pictures are handed to the GPU in batches of at most eight, each batch in one submission that takes about 13 ms. A view that starts to move again waits for one batch at most and ends the rest. When several settled pictures are requested in a row, as during a window resize, the newest waits for the one in flight and those between are never begun. Exports remain one submission. No further frames are scheduled while idle.
- Both renderers follow [changes in display density](https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio) even when the CSS size stays fixed. The canvas can use up to 4× on small displays. Resolution above 2× is limited to 2,073,600 pixels and 4,096 pixels on either axis. Larger canvases keep the prior 2× ceiling. A 325 × 256 CSS pixel view on a 3× display now uses 975 × 768 physical pixels.

## Frame pacing

A frame in motion has a fixed budget. The governor is told what each frame cost: the time from the moment the frame is handed to the renderer, after its animation frame has moved the camera, until the GPU has finished it. On WebGPU that time is read from the GPU's own clock where the browser offers one, and taken from the browser's answer otherwise. WebGPU times every frame it begins and WebGL 2 times one frame at a time. The governor adjusts only the number of pixels drawn while the view moves. The settled picture, exports, picking and measurements always use full resolution and the original data.

- The governor learns the display period from the gaps between animation frames. The budget is the longest whole number of periods that still gives sixty frames a second: 16.7 ms at 60 and 120 Hz, 13.9 ms at 144 Hz and 11.1 ms at 90 Hz. The budget never exceeds one 60 Hz frame. On a display slower than 60 Hz the governor still aims at 16.7 ms, so a page that is itself slow cannot teach it a longer period.
- On WebGPU with direct presentation the renderer reads the GPU's own clock where the device offers [timestamp queries](https://developer.mozilla.org/en-US/docs/Web/API/GPUQuerySet). It asks for them when the adapter lists them. Every frame in motion reads the clock twice: at the start of an empty pass before its commands, and at the end of the pass that fills the canvas. Both readings are resolved inside the frame's own submission, into a buffer of their own of 16 bytes, and come back with its fragment counters. The buffer has to be that small: Chromium before 149 works over the whole buffer that readings are resolved into and refuses a large one with a validation error, which would send the viewer back to WebGL 2. A frame's own time is the time it took to hand over, the time between the two readings, and an allowance of 3 ms for what the browser does after the frame. That is about what the browser's answer adds to a frame that waits for nothing. A reading that left zeros or ran backwards is not used. Chromium 156 rounds the readings of an ordinary page to 65,536 ns (about 0.07 ms), so a very light frame can read as no time at all.
- The clock says whether a frame had room. A frame whose own time is 15 ms or less costs that, and never more than the time until its counters were mapped, which is what the browser itself says the frame took. The browser's answer is not the cost of such a frame, because it includes waits that fewer pixels do not shorten. A browser in a window answers at about the time the display takes the picture, and another program's turn on the GPU delays the answer too. "The GPU's own clock, 19 December 2026" gives the two times side by side.
- How late a late frame was is the browser's to say. A frame whose own time is over 15 ms costs the time until its counters were mapped, exactly as without a clock. Whether fewer pixels cure a view that is late shows in the wait behind its frames and not in the GPU's own time. A GPU that saves power changes its clock with its load, so its time over a frame stays much the same while that wait comes and goes. The 15 ms are just under the late threshold at 60 Hz (15.3 ms) and are not adjusted to other displays.
- The clock is believed only while the browser's answers keep up with the frames. The renderer counts how far they have fallen behind. The count goes up by one for a frame that was answered after the next picture was asked for and down by two for one answered before, and stays between 0 and 36. From 24 on every frame costs the time until its counters were mapped. In a window the answers of a heavy view come late for a dozen or two frames in a row now and then, although every second still shows 59 frames or more, and that seldom reaches 24. A view that cannot keep up has nearly every answer late and stays near 36. The same rule keeps a clock that read too little from hiding a GPU that is short of time for long.
- Without timestamp queries the cost is the time until the frame's counters are mapped, which follows the completion of its queue submission. Copy mode always times the whole transfer, which fewer pixels do shorten. WebGL 2 polls a [fence](https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/fenceSync) placed after the frame, every 3 ms for up to one second.
- A late frame is one that used more than 92% of the budget (15.3 ms at 60 Hz). The next frames are drawn with fewer pixels, stretched to the same CSS size, in three cases. At least eleven of the last twelve frames were late. At least four frames were late in each of the last three dozens. Or four of the last twelve were late and the median of the last 36 frames is above 90% of the late threshold (13.8 ms at 60 Hz). The lower bound is 60% of each edge on a 1× display and 30% at 2× and above, which keeps at least 0.6 device pixels per CSS pixel on those displays. Below 1× the bound stays at 60% of each edge. `data-scale` on the stage reports the share of each edge in use.
- A few late frames in a row do not reduce a view whose usual frame is well within the budget. A GPU that saves power lowers its clock to match its load, so its frames take about the same time at any size. Its clock also dips for a few frames every few seconds. Fewer pixels would not shorten those frames.
- A frame that took more than two budgets is treated as a stall caused by another program and is not counted, unless at least eleven of the last twelve frames were late. A GPU that is late with every frame therefore gets its first reduction after twelve frames.
- A view at its lower bound has nothing left to give. Late frames there take nothing and do not restart the count towards the next weighing, so the question whether the pixels already taken were the right ones is still asked.
- A weighing comes every 60 frames at the earliest, and less often after failed trials, up to every 900 frames.
- The first weighing after a reduction asks for the previous size again in one step when the view had been on time before: at least twelve of its last 36 frames were. A view at its lower bound is asked the same when more than a fifth of its frames are still late and its median frame takes no more than 20% over the late threshold. The size asked for is kept unless its slow frames take more than 10% longer than those of the smaller picture did, or than its usual frame where it had none. A size that holds for 90 frames, or that is kept on that comparison, is left alone for a growing interval, as described below. One that fails is asked for again only for a view that is still at its lower bound, and only after twice the interval.
- Otherwise pixels return in trial steps of a quarter more to twice as many. The first four frames of a larger picture are not counted, because a new size and a rising clock both cost frames. After them late frames are passed over until one is on time, eight at most. That allowance ends once failed trials have stretched the interval between weighings beyond 120 frames, because the GPU is then short of time. A trial is reverted when three of its next six frames used more than 85% of the budget, and the next trial then waits twice as long. Growth is therefore judged against a stricter threshold than reductions are, so a view is not pushed to the edge of being late. A limit learned under a load can outlast it by about 20 seconds of motion.
- When smaller frames are no faster, the delay does not come from the picture's size. The governor then returns the pixels of that step and looks away for a growing interval, from 120 up to 1,800 frames. If some frames of the view were on time before the first of several steps, all of the steps are returned. A step that made frames at least 15% faster is kept even when they are still late. If most frames of the smaller view are then late and take as long as those of the whole view did, in three runs of late frames in a row, all of the pixels return.
- At a weighing after a reduction the governor compares the median frame time with the median before it. If the median before was above 90% of the late threshold and the smaller view's median is not at least 15% lower, the GPU has slowed down to its load. The pixels return and the view is left alone for 1,800 frames, about 30 seconds of motion.
- The governor keeps watching a view whose pixels it has returned. If at least eleven of twelve frames at that size are late, the view does need fewer pixels and the reduction is applied again at once. This correction is made once. If the smaller view is again no faster, the frames are late whatever their size. A reduction that twelve late frames have confirmed is not returned because of slow frames that come later, unless eleven of twelve are late again.
- Some cases remain outside what the governor can tell apart. Where the cost is the browser's answer (WebGL 2, copy mode, a browser without timestamp queries), another program that delays more than about half of all frames makes the view look like one that the GPU cannot draw in time, and the motion resolution may drop without benefit. Stalls shorter than two budgets on a third of the frames look like slow frames of the view's own. The governor then tries fewer pixels, finds no gain and returns them. In a window the answer also includes the wait for the display, so it stays near the display period however light the view is (see "In a window" under "Pacing in the application, 18 December 2026"). On a GPU that saves power, frames of a heavy view then sit close to the late threshold at every size, and the governor still reduces such a view at times.
- With the GPU's own clock those waits reach the cost only once the answers have fallen behind. A stall of another program's that keeps them behind for more than about half a second is then read as it is without a clock, and the view may be drawn smaller for a second or two. Another program that holds the GPU most of the time keeps the answers behind throughout, and the governor then behaves as it does without a clock. The heaviest view measured sits at that edge on an idle GPU: in three runs of a minute it was drawn below full size for 0%, 2% and 26% of the frames, for up to seven seconds at a time, where the release before the clock drew it smaller for 84 to 100% of them. The 3 ms allowance, the 15 ms and the count of 24 are fixed numbers taken from one workstation and a virtual display. A display whose browser needs much more than 3 ms after a frame will fall behind at a size the clock accepts, and is then governed by its answers. The readings of the clock are taken as true while the answers keep up. No driver that reads too little was looked for.
- A GPU that is short of time and also saves power is the hardest case for either clock. The rules that leave a dip of the clock alone also delay each reduction by a few frames, so in a simulation about 4% of such a GPU's own frames still exceeded 16.7 ms. No such GPU was measured.
- A frame in motion is not begun while the GPU still holds two earlier ones, or three in copy mode. The view is asked for again in the next animation frame, so a drag that stops there still gets its last picture.
- Each backend keeps its own governor for the life of the page, so a second viewer starts from what the first one learned. The idle WebGL canvas shrinks to 1 × 1 pixel while the WebGPU surface is shown. It is redrawn at once on a fallback.

## Inspect a continuous surface

Choose **Surface → Probe surface** beside **Contact dots** and **van der Waals**. **Whole protein** and **Focus pocket** keep the same camera controls. In pocket view the foreground recedes through a soft section. The matte inside is the reverse side of the actual boundary. Selecting a different pose does not move the receptor, resample its surface or assign a score to the drawing.

- This is an approximate solvent-excluded surface. It uses the heavy atoms of the displayed receptor, the viewer's van der Waals radii and a 1.4 Å spherical probe. Water filtering, alternate locations and the unknown-element radius follow the existing reader and radius table. A closed void may hold a probe without a path from bulk solvent. The drawing cannot establish accessibility, surface area, chemistry, affinity or dynamics.
- A local worker constructs the surface only when requested. It clips each pair circle of expanded spheres against neighbouring caps, preserving exposed arc endpoints. Interior distance uses radial projections and samples spaced at most 0.4 grid units apart along exposed arcs. The zero level is one probe radius in from this boundary. The grid is fixed in receptor space at 0.12 to 0.64 Å. Small structures use finer sampling when the estimated arc work and grid size allow it. The actual spacing appears below the view. Features near or below that scale may merge, separate or disappear.
- A monotone cubic locates each edge crossing. A shared bilinear saddle decision connects ambiguous faces. Separate loops in a cell retain separate contours. Shading uses gradients and a bounded tangent-plane depth correction. A single pass redirects exceptional shading normals at sharp junctions towards the incident face hemispheres, leaving the sampled geometry unchanged. Neither the facets nor the control points can become atoms. A pointer ray checks the visible shell before returning a candidate. Keyboard selection and all quantitative measurements use the original atomic data.
- Both renderers consume one indexed mesh. Toggling off, replacing the receptor or unmounting the view cancels pending work. Changing the pose retains the mesh. Context recovery reuses its CPU copy. Over-budget or unavailable workers leave the original view in place and explain the available alternatives. Bounds include 120,000 input atoms, 4.8 million grid samples, 480,000 vertices and limits on crowded neighbourhoods.

The geometric model draws on [rolling-probe patches](https://cg.ivd.kit.edu/downloads/bcb10_147.pdf) and the [distance transform definition of molecular surfaces](https://pmc.ncbi.nlm.nih.gov/articles/PMC2779860/). The mesh uses the [asymptotic decider](https://graphics.stanford.edu/courses/cs164-10-spring/Handouts/paper_p83-nielson.pdf) for ambiguous shared faces. The depth correction takes inspiration from [Phong tessellation](https://www.cs.jhu.edu/~misha/ReadingSeminar/Papers/Boubekeur08.pdf). This implementation samples the boundary and estimates curvature. It is a visualization, with no analytical accuracy guarantee.

## Limits and recovery

WebGL 2 remains a prerequisite for the initial viewer and the recovery path. Unsupported WebGPU, software fallback adapters, startup in forced colours or a failed initialization retain the GL renderer. Device loss or a failed interactive frame replays the current scene on GL. GL retains its existing transparency approximation. There is no fixed layer count per pixel on WebGPU. Shared storage targets three nodes per sample across the image, subject to the device's storage binding limit and a small-frame minimum. Dense overlap increases resolve time. On overflow, the renderer divides the view into disjoint rectangles and retries using the same global rays, opaque neighbours and sample positions. The pool can then serve each rectangle in turn. A frame in motion that overflows leaves the previous complete picture on screen for that frame and is redrawn in rectangles unless a newer view is already on its way. Later frames of the same kind keep the division, including at a different resolution. Frames in motion and settled pictures learn it separately. A frame whose counters arrive after the size has changed can leave the first frame at the new size held back once more. If an 8 × 8 grid still cannot hold the fragments, the interactive renderer falls back or the export fails. A failed export must never be interpreted as a complete scientific image. On WebGPU the image of the view as shown is drawn off screen with the screen's backdrop and at the screen's size. It is the settled picture even while the view moves and the canvas holds a smaller frame. An image waits for a settled picture on its way to the screen and for one queued behind it.

## Reproduce the checks

Start the normal local Vite server in `apps/web` using `npm run dev`. In a second terminal in that directory set `LIGANDRY_DEV_ORIGIN` to the local URL if it differs from `http://127.0.0.1:5173`. Set `LIGANDRY_CHROMIUM` to a local Chromium binary when using a non-default Playwright install. The following switches apply only to the disposable test process on Linux.

```bash
LIGANDRY_ANGLE=swiftshader node scripts/verify-webgpu.mjs
LIGANDRY_ANGLE=vulkan node scripts/verify-webgpu.mjs
LIGANDRY_ANGLE=vulkan LIGANDRY_PRESENTATION=copy node scripts/verify-webgpu.mjs
# Without --enable-unsafe-webgpu, where the browser offers WebGPU without it: the GPU's clock is rounded as for any page.
LIGANDRY_ANGLE=vulkan LIGANDRY_PLAIN=1 node scripts/verify-webgpu.mjs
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

The transparency check uses synthetic primitives and an independent CPU compositing calculation. It checks all bytes after reversing draw order, opaque occlusion, transparent export, empty background and one device-loss notification. A second calculation checks the alpha of a sphere at the four individual ray offsets. The test clears the scene and requires byte-identical output on replay. A dense 16-layer case forces a retry and checks the number of canvas updates and the displayed pixel. An odd-sized shaded frame with a depth discontinuity checks for seams across a forced 3 × 3 grid. The motion checks read the canvas in the task that draws a frame and require the finished picture there. A dense frame must leave the previous picture byte-identical, then appear whole after one redraw. A divided frame must appear at once. Doubling the layers must be caught by the per-tile verdict and a frame at another size must keep the division. On direct presentation a frame held back at a new size must show the previous picture enlarged. Four settled pictures requested in a row must begin two and show the newest. An image of the view as shown must equal the settled picture byte for byte while the canvas holds a smaller frame in motion. An image requested while one settled picture is in flight and another waits must end neither. A frame in motion must say what it cost once, and no more than the time its answer took. Where the device has timestamp queries and presents directly, the check also reads the GPU's own time of eight sparse and eight crowded frames in motion. None may be missing or longer than the frames took, the cost must hold it, and a crowded picture of a million pixels must read more than a sparse one of four thousand. The readings must be resolved into a buffer of 256 bytes at most, because an older Chromium refuses a large one and the browser of the check would not show that. In copy mode no reading may appear and nothing may be resolved. `LIGANDRY_PRESENTATION=copy` forces the copy path on a machine that can present directly. The benchmark reports raw samples, adapter, renderer and test mode for three scenes and three viewport sizes. The harness isolates renderer modules from development shell reloads, waits for the test document to paint and aborts on context loss. Synchronized WebGPU measurements wait for completion including the presentation copy in copy mode. The synchronized loop verifies every presentation and waits for the final direct swap-chain copy to complete. It cannot measure physical display scanout. GL waits on a one-pixel readback. Different transfer costs limit direct comparison. Animation-frame intervals quantify browser cadence separately. Inspect the actual adapter on each machine. A low-power preference can select the same discrete GPU.

The probe benchmark uses the same renderer, frames, camera and structures with the pocket section enabled. It times CPU construction separately. GPU p95 excludes mesh creation and upload. For pacing, combine `LIGANDRY_PROBE=1` with `LIGANDRY_PACED=1`. CI exercises the surface switch, idle frame count, accessible labels, phone controls, context restoration and interrupted construction. The geometry tests include a single sphere, paired spheres with and without a neck, consistent winding, translation and occlusion on both sides of a cut.

The streaming test runs at the browser’s animation-frame cadence. It preserves the viewer’s normal limit of in-flight frames, two on direct presentation and three on the copy path. On direct presentation a frame is on the swap chain when its animation frame ends, and the recorded time runs until the GPU has finished it. On the copy path it runs until the pixels are on the canvas. The report separates submissions delayed by back pressure, superseded images and distinct canvas changes observed at frame boundaries. It records a null duration for a missed presentation. Check the counts alongside the timings. Use a fresh profile and record the actual adapter, driver, browser, presentation mode, concurrent load and display configuration.

### Pacing in the application

`scripts/benchmark-pacing.mjs` measures the built application instead of the renderer alone. It serves a production build with the fake API, opens a results page in a desktop, laptop, phone or tablet profile and drags the scene with the pointer or a finger. An init script wraps `requestAnimationFrame` and the GPU queue. By default it changes nothing in the page. Two options do add work of their own and are described below. The report gives the frames the browser offered, the frames drawn and shown per second, the worst second, and the time of each frame from the start of its animation frame until the GPU finished it. A shown frame is a display refresh that received a picture. Two pictures put on the canvas before the same refresh count once. Each run starts its own server on a free port and records the entry script of the build it measured, so two runs never read each other's build.

```bash
LIGANDRY_WEB_OUT=/tmp/ligandry-web npx vite build --mode production
export LIGANDRY_WEB_OUT=/tmp/ligandry-web LIGANDRY_SCENE=probe LIGANDRY_SECONDS=60
LIGANDRY_PROFILE=desktop LIGANDRY_FULLSCREEN=1 node scripts/benchmark-pacing.mjs > desktop.json
LIGANDRY_PROFILE=phone LIGANDRY_CPU=4 node scripts/benchmark-pacing.mjs > phone.json
LIGANDRY_PROFILE=phone LIGANDRY_RENDERER=webgl2 LIGANDRY_ANGLE=swiftshader node scripts/benchmark-pacing.mjs > software.json
LIGANDRY_PROFILE=laptop LIGANDRY_FULLSCREEN=1 LIGANDRY_GPU_LOAD=8 node scripts/benchmark-pacing.mjs > shared-gpu.json
# In a window, on an X display of its own the size of the profile's screen.
xvfb-run -a -s "-noreset -screen 0 2880x1800x24" env LIGANDRY_HEADED=1 LIGANDRY_PROFILE=laptop LIGANDRY_FULLSCREEN=1 node scripts/benchmark-pacing.mjs > window.json
# The same with the GPU's own time of every frame beside the browser's, and with an emulated slower GPU.
xvfb-run -a -s "-noreset -screen 0 1920x1200x24" env LIGANDRY_HEADED=1 LIGANDRY_GPU_CLOCK=1 node scripts/benchmark-pacing.mjs > clock.json
xvfb-run -a -s "-noreset -screen 0 1920x1200x24" env LIGANDRY_HEADED=1 LIGANDRY_GPU_CLOCK=1 LIGANDRY_GPU_SLOW=16000 node scripts/benchmark-pacing.mjs > slow.json
```

The phone and tablet profiles set a viewport, a pixel ratio and touch input on the machine that runs the test. `LIGANDRY_CPU` slows the page's main thread through the DevTools protocol. `LIGANDRY_GPU_LOAD` adds unrelated GPU work to every frame and SwiftShader draws in software. The added work is sized by timing a few passes when the page loads. On a GPU that other programs use, that timing varies between runs, so set `LIGANDRY_GPU_PASSES` to give two builds the same work. `LIGANDRY_GPU_CLOCK=1` reads the GPU's own clock for every batch of commands, whatever the build. The script asks for a device with timestamp queries and adds an empty pass at each end of every batch, so the report's `gpuClock` is the time the GPU worked on a frame, beside the time until the browser said it was finished. `LIGANDRY_GPU_SLOW` adds a pass of so many steps for each pixel of the canvas inside the frame's own commands, just before the pass that fills the canvas. Unlike `LIGANDRY_GPU_LOAD` this work shrinks when the view is drawn smaller, so it is the load that fewer pixels do cure. `LIGANDRY_GPU_SLOW_SIZE` gives that pass a fixed size instead, to find how much of its own work a frame can carry before frames are lost. `LIGANDRY_PLAIN=1` starts the browser without `--enable-unsafe-webgpu`. These are emulations of slower devices on the test machine's own hardware. They are never measurements of a phone or of an integrated GPU. The report's `host` block gives the time this run's processes waited for a CPU. Record what other programs did to the GPU during a run, because a shared machine shows in every number. `LIGANDRY_RAW=1` adds every frame with the moment it began and the wall-clock time of the first one. A per-second process monitor such as `nvidia-smi pmon -d 1 -o T` can then separate the seconds in which another program held the GPU.

## Workstation measurements

The tables of this section and of “Sustained rotation” were recorded with the releases before same-frame presentation and the frame governor. “Pacing in the application, 18 December 2026” compares that release with the current one.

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

### Pacing in the application, 18 December 2026

These runs compare release `b288de5` (old) with the same-frame presentation and the frame governor (new) through `scripts/benchmark-pacing.mjs`. Each run drags the probe-surface scene of a results page with the pointer or a finger, in headless Chromium 156 with ANGLE on Vulkan, direct presentation and a 60 Hz animation clock, on the RTX 4090 workstation. Frame time runs from the start of a frame's animation callback until the GPU has finished the frame. The target is a p95 under 16.7 ms and no second with fewer than 58 shown frames.

The tables up to "In a window" were recorded with release `5b9026d`. Its governor was reworked later that evening after the runs in a window, and "In a window" compares the two versions. The rules under "Frame pacing" are those of the reworked one. What that governor is told a frame cost changed the day after, as "The GPU's own clock, 19 December 2026" describes.

The tables were recorded between 18:07 and 18:39, one build after the other for each view. The GPU was idle for most of that time. Its driver then lowers the clock from 2,520 MHz to between 210 and 915 MHz, so a frame takes two to three times as long as on a GPU that other work keeps at full clock. The "GPU clock" column is the median of one `nvidia-smi` reading a second during the run. "Other programs on the GPU" is the share of GPU time that other sessions took, from one `nvidia-smi pmon` sample a second. "Frames below full size" is the share of animation frames in which the governor drew the moving view with fewer pixels.

**One minute a view, old and new back to back**

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Frame p50 (ms) | p95 | p99 | Longest | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | Old | 59.02 | 48 | 6 of 59 | 10.5 | 15.1 | 46.3 | 210.0 | 1 (1) | 0% | 3% | 405 |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | New | 59.29 | 50 | 5 of 59 | 9.4 | 13.2 | 31.8 | 179.4 | 1 (0.6) | 7% | 3% | 278 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Old | 59.94 | 56 | 1 of 59 | 9.2 | 11.7 | 18.4 | 52.2 | 1 (1) | 0% | 0% | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | New | 60.02 | 59 | 0 of 59 | 6.6 | 7.7 | 9.6 | 38.6 | 1 (1) | 0% | 0% | 210 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Old | 59.82 | 56 | 1 of 59 | 13.8 | 17.9 | 18.8 | 52.9 | 1 (1) | 0% | 0% | 855 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | New | 60.00 | 59 | 0 of 59 | 9.1 | 14.3 | 20.3 | 47.3 | 1 (0.7) | 10% | 0% | 780 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | Old | 59.92 | 57 | 1 of 59 | 10.4 | 13.6 | 19.8 | 45.7 | 1 (1) | 0% | 0% | 210 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | New | 60.02 | 59 | 0 of 59 | 7.4 | 9.9 | 13.2 | 32.5 | 1 (1) | 0% | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Old | 59.92 | 59 | 0 of 59 | 9.0 | 12.0 | 19.8 | 55.5 | 1 (1) | 0% | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | New | 59.67 | 52 | 1 of 59 | 6.8 | 11.9 | 23.1 | 178.6 | 1 (0.36) | 16% | 5% | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGL 2 | Old | 60.02 | 60 | 0 of 59 | 4.7 | 5.8 | 6.2 | 8.1 | 1 (1) | 0% | 0% | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGL 2 | New | 60.02 | 59 | 0 of 59 | 5.2 | 6.3 | 6.5 | 8.8 | 1 (1) | 0% | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | Old | 60.02 | 59 | 0 of 59 | 5.3 | 6.4 | 7.3 | 12.5 | 1 (1) | 0% | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | New | 60.02 | 59 | 0 of 59 | 4.3 | 6.4 | 7.2 | 10.7 | 1 (1) | 0% | 0% | 210 |

The new build met the p95 target in 7 of 7 minute-long runs and the old build in 6 of 7. Seconds under 58 shown frames: 6 of 413 (new) and 9 of 413 (old). Both targets together were met in 5 of 7 runs (new) and 3 of 7 (old). The two runs in which the new build had a second under 58 frames were the two that another program disturbed. In the desktop full-screen pair it took up to 48% (old) and 61% (new) of the GPU in bursts, and both builds lost frames. In the phone run 14 of 16 frames in a row took 30 to 58 ms. The governor cannot tell such a run from a GPU that is short of time. It drew the next frames at 55% and then 36% of each edge and was back at full size 9.6 seconds later.

In the laptop view the idle GPU settled at a clock where the usual frame took 13 to 14 ms, close to the late threshold of 14.2 ms. The governor reduced that view four times, for one to three seconds each. The old build spent the same minute with a p95 of 17.9 ms.

**The same views an hour earlier, with an earlier version of the governor**

This version reduced a view whenever four of its last twelve frames were late. The desktop full-screen, laptop and tablet pairs ran on the idle GPU and the other four while other sessions used it. The clock was logged from 17:25 on.

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Frame p50 (ms) | p95 | p99 | Longest | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | Old | 59.60 | 57 | 1 of 59 | 11.7 | 14.9 | 21.3 | 49.1 | 1 (1) | 0% | 0% | – |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | New | 59.95 | 58 | 0 of 59 | 5.8 | 14.4 | 23.9 | 48.6 | 1 (0.67) | 8% | 7% | – |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Old | 59.92 | 56 | 1 of 59 | 7.5 | 12.6 | 18.7 | 56.8 | 1 (1) | 0% | 16% | 2520 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | New | 59.99 | 58 | 0 of 59 | 2.8 | 6.4 | 10.4 | 46.8 | 1 (1) | 0% | 47% | 2520 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Old | 59.25 | 56 | 2 of 59 | 15.1 | 18.8 | 29.4 | 47.3 | 1 (1) | 0% | 0% | – |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | New | 59.99 | 59 | 0 of 59 | 10.0 | 13.6 | 18.6 | 51.1 | 0.67 (0.47) | 90% | 0% | 322 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | Old | 59.87 | 59 | 0 of 59 | 10.2 | 13.2 | 19.3 | 43.1 | 1 (1) | 0% | 0% | 210 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | New | 59.97 | 57 | 1 of 59 | 8.0 | 10.7 | 18.9 | 54.1 | 1 (0.79) | 0% | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Old | 59.79 | 57 | 1 of 59 | 9.1 | 11.8 | 21.3 | 54.3 | 1 (1) | 0% | 28% | 2520 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | New | 59.99 | 59 | 0 of 59 | 4.3 | 7.4 | 9.4 | 40.3 | 1 (0.65) | 5% | 57% | 2520 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGL 2 | Old | 59.99 | 60 | 0 of 59 | 3.1 | 5.3 | 5.6 | 7.8 | 1 (1) | 0% | 66% | 2520 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGL 2 | New | 60.02 | 59 | 0 of 59 | 3.0 | 5.1 | 5.4 | 6.8 | 1 (1) | 0% | 65% | 2520 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | Old | 60.02 | 59 | 0 of 59 | 4.2 | 6.9 | 8.2 | 12.8 | 1 (1) | 0% | 65% | 2520 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | New | 60.02 | 60 | 0 of 59 | 5.3 | 6.3 | 7.7 | 16.4 | 1 (1) | 0% | 45% | 2520 |

On the idle GPU that rule kept the laptop view below full size for 90% of the minute, at a median of 67% of each edge. Its frames took 10.0 ms at the median, against 9.1 ms in the later run that drew 90% of its frames at full size. A GPU that lowers its clock to its load takes about as long for a smaller frame, and each burst of late frames while the clock rose again cost more pixels. The rules under "Frame pacing" follow from this run. They leave such a view alone unless its usual frame is itself close to late.

**Short pairs, one run of 12 s for each build and view, on the idle GPU**

| View | Renderer | Old p50 (ms) | Old p95 | New p50 | New p95 | Other programs on the GPU |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | 12.1 | 15.3 | 9.5 | 12.3 | 0% |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | 10.0 | 11.9 | 6.9 | 8.3 | 0% |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | 8.4 | 10.9 | 5.5 | 7.1 | 0% |
| Laptop, 1440 × 900 at 2×, full screen, backbone | WebGPU | 9.0 | 13.5 | 7.2 | 12.8 | 0% |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | 14.8 | 18.2 | 7.3 | 13.6 | 0% |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | 10.0 | 12.9 | 8.4 | 10.6 | 0% |
| Phone, 390 × 844 at 3×, in the page, backbone, CPU 4× slower | WebGPU | 11.1 | 13.3 | 5.6 | 7.9 | 0% |
| Phone, 390 × 844 at 3×, in the page, probe | WebGPU | 8.8 | 11.1 | 5.8 | 6.8 | 0% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | 9.2 | 12.8 | 6.5 | 7.8 | 0% |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGL 2 | 4.9 | 5.9 | 4.5 | 5.7 | 0% |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGL 2 | 8.4 | 10.5 | 7.9 | 11.1 | 0% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | 5.9 | 8.3 | 4.0 | 6.0 | 0% |

Across these 12 runs a build, p95 stayed under 16.7 ms in 12 (new) and 11 (old). Frames of 16.7 ms or more were 0.4% (new, 34 of 8,639) and 2.2% (old, 193 of 8,639). Frames over 33.3 ms numbered 2 and 4. The new build skipped 0 of 8,641 display refreshes and the old build 0 of 8,641.

**Emulations of slower devices, on the same GPU**

| Emulation | Renderer | Build | Runs | Shown per second | Slowest second | Frame p50 (ms) | p95 | Motion scale, median (lowest) | Other programs on the GPU |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Laptop, 1440 × 900 at 2×, full screen, probe, 90 passes of added GPU work a frame | WebGPU | Old | 2 | 15.0 | 15 | 127.2 | 160.4 | 1 (1) | 0% |
| Laptop, 1440 × 900 at 2×, full screen, probe, 90 passes of added GPU work a frame | WebGPU | New | 2 | 19.9 | 17 | 14.0 | 162.9 | 0.87 (0.49) | 0% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower, 60 passes of added GPU work a frame | WebGPU | Old | 2 | 26.1 | 21 | 9.4 | 186.8 | 1 (1) | 0% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower, 60 passes of added GPU work a frame | WebGPU | New | 2 | 29.6 | 24 | 6.8 | 214.9 | 1 (1) | 0% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 6× slower | WebGPU | Old | 1 | 49.3 | 45 | 15.3 | 27.7 | 1 (1) | 0% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 6× slower | WebGPU | New | 1 | 59.7 | 57 | 8.0 | 12.5 | 1 (1) | 0% |
| Desktop, 1920 × 1080 at 1×, in the page, backbone, software rendering (SwiftShader) | WebGL 2 | Old | 1 | 2.0 | 1 | – | – | 1 (1) | 0% |
| Desktop, 1920 × 1080 at 1×, in the page, backbone, software rendering (SwiftShader) | WebGL 2 | New | 1 | 2.2 | 1 | – | – | 1 (0.6) | 0% |
| Phone, 390 × 844 at 3×, in the page, backbone, software rendering (SwiftShader) | WebGL 2 | Old | 1 | 3.2 | 2 | – | – | 1 (1) | 0% |
| Phone, 390 × 844 at 3×, in the page, backbone, software rendering (SwiftShader) | WebGL 2 | New | 1 | 3.6 | 2 | – | – | 1 (0.55) | 0% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower, 60 passes of added GPU work a frame | WebGL 2 | Old | 1 | 60.1 | 59 | 12.9 | 14.6 | 1 (1) | 0% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower, 60 passes of added GPU work a frame | WebGL 2 | New | 1 | 60.1 | 60 | 12.9 | 13.9 | 1 (0.78) | 0% |

With the page's main thread six times slower, the old build showed 49.3 frames a second and the new build 59.7, because a moving frame no longer waits for the CPU to read a counter back. Neither build reached 60 frames a second under the added GPU work on WebGPU. That work is the same at any picture size, so fewer pixels remove little of it. On WebGL 2 the phone emulation held 60 frames a second with both builds. SwiftShader drew two to four frames a second with either build. Software rendering needs less geometry, which this change does not provide.

**In a window**

The tables above come from a browser without a window, which has no display to wait for. The runs below used a window on an X server of their own (`LIGANDRY_HEADED=1` under `xvfb-run`, with a screen the size of the profile's display), still on the RTX 4090. They compare three builds: release `b288de5` (old), release `5b9026d` with the first version of the governor, and the governor as reworked the same evening.

In a window the browser reports a frame's work as finished at about the time the display takes the picture, not when the GPU has done it. On the backbone view the old build's first submission of a frame, which does not draw to the canvas and is followed by a wait, was reported 2.8 ms after it was sent, at the median. With same-frame presentation the frame of that view was reported 14.0 ms after its animation frame began, close to the next refresh, against 6.6 ms without a window. A build that sent the work and the copy to the canvas as two submissions did not change this: the work was still reported 11 ms after it was sent. "Time to leave the GPU" in these tables is therefore near the display period however light the view is. It is also what the governor's clock reads. Shown frames a second and seconds under 58 are the figures to compare.

*GPU idle, one minute a view*

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Time to leave the GPU, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | Old | 59.22 | 57 | 2 of 59 | 14.5 | 21.0 | 1 (1) | 0% | 675 |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | First governor | 59.95 | 56 | 1 of 59 | 13.0 | 15.1 | 0.84 (0.6) | 100% | 210 |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | Reworked | 59.97 | 57 | 1 of 59 | 12.9 | 16.2 | 0.81 (0.65) | 98% | 270 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Old | 59.72 | 56 | 2 of 59 | 18.5 | 19.6 | 1 (1) | 0% | 240 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | First governor | 59.95 | 56 | 1 of 59 | 14.0 | 16.2 | 1 (0.79) | 3% | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Reworked | 59.97 | 57 | 1 of 59 | 14.0 | 15.1 | 1 (0.61) | 3% | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | Old | 59.49 | 58 | 0 of 59 | 14.3 | 18.9 | 1 (1) | 0% | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | First governor | 60.00 | 59 | 0 of 59 | 11.2 | 13.2 | 1 (0.78) | 2% | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | Reworked | 60.00 | 59 | 0 of 59 | 11.3 | 13.6 | 1 (1) | 0% | 210 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Old | 58.65 | 48 | 12 of 59 | 13.5 | 19.4 | 1 (1) | 0% | 780 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | First governor | 59.90 | 56 | 1 of 59 | 11.9 | 19.3 | 0.69 (0.47) | 83% | 622 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Reworked | 59.80 | 54 | 2 of 59 | 12.0 | 16.1 | 0.56 (0.35) | 67% | 368 |
| Laptop, 1440 × 900 at 2×, in the page, probe | WebGPU | Old | 59.15 | 54 | 6 of 59 | 13.4 | 19.7 | 1 (1) | 0% | 780 |
| Laptop, 1440 × 900 at 2×, in the page, probe | WebGPU | First governor | 59.99 | 59 | 0 of 59 | 11.7 | 15.4 | 0.81 (0.56) | 84% | 255 |
| Laptop, 1440 × 900 at 2×, in the page, probe | WebGPU | Reworked | 59.94 | 57 | 1 of 59 | 11.3 | 18.3 | 0.87 (0.59) | 70% | 525 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | Old | 59.12 | 55 | 3 of 59 | 13.8 | 19.1 | 1 (1) | 0% | 210 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | First governor | 60.02 | 59 | 0 of 59 | 10.6 | 13.5 | 1 (1) | 0% | 210 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | Reworked | 60.00 | 59 | 0 of 59 | 10.8 | 12.9 | 1 (1) | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Old | 59.77 | 54 | 2 of 59 | 12.2 | 24.1 | 1 (1) | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | First governor | 60.02 | 59 | 0 of 59 | 8.2 | 9.9 | 1 (1) | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Reworked | 58.78 | 30 | 3 of 59 | 6.8 | 10.8 | 1 (0.65) | 1% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | Old | 59.39 | 46 | 4 of 59 | 6.4 | 11.1 | 1 (1) | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | First governor | 60.02 | 59 | 0 of 59 | 4.0 | 7.3 | 1 (1) | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | Reworked | 60.02 | 59 | 0 of 59 | 4.5 | 7.4 | 1 (1) | 0% | 210 |

Over the eight views the old build showed 59.31 frames a second and had 31 of 472 seconds under 58 frames. The first governor showed 59.98 with 3 such seconds and the reworked one 59.81 with 8. Three of those 8 are in its phone run, two of them the run's last two seconds, when animation frames came up to 384 ms apart. Processes on the machine waited 990 ms for a CPU during that minute, against 100 to 200 ms in the other runs of that build. On the idle GPU the two governors cannot be told apart by these runs. Both draw the heavy views below full size for most of a minute. The frames of those views sit near the late threshold at every size, because the time includes the wait for the display and the GPU lowers its clock to its load.

*GPU shared with other sessions, one minute a view*

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Time to leave the GPU, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU (fell back to WebGL 2) | Old | 59.60 | 51 | 3 of 59 | 11.1 | 25.7 | 1 (1) | 0% | 2% |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | First governor | no viewer at the end of the run | | | | | | | |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Old | 59.54 | 52 | 3 of 59 | 13.4 | 19.4 | 1 (1) | 0% | 37% |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | First governor | 59.25 | 44 | 6 of 59 | 12.8 | 19.9 | 0.67 (0.6) | 90% | 62% |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | Old | 57.90 | 45 | 15 of 59 | 14.3 | 28.4 | 1 (1) | 0% | 1% |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | First governor | 59.09 | 44 | 6 of 59 | 11.7 | 15.7 | 1 (0.6) | 5% | 1% |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU (fell back to WebGL 2) | Old | 60.00 | 59 | 0 of 59 | 5.8 | 9.6 | 1 (1) | 0% | 64% |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | First governor | 59.95 | 56 | 1 of 59 | 10.3 | 13.4 | 1 (1) | 0% | 59% |
| Laptop, 1440 × 900 at 2×, in the page, probe | WebGPU | Old | 41.82 | 0 | 21 of 59 | 11.3 | 32.5 | 1 (1) | 0% | 46% |
| Laptop, 1440 × 900 at 2×, in the page, probe | WebGPU | First governor | 58.42 | 36 | 7 of 59 | 10.2 | 18.7 | 1 (0.7) | 19% | 48% |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | Old | 59.69 | 51 | 3 of 59 | 10.0 | 14.7 | 1 (1) | 0% | 49% |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | First governor | 59.64 | 51 | 4 of 59 | 7.3 | 11.1 | 1 (0.32) | 25% | 42% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Old | 58.60 | 42 | 6 of 59 | 14.2 | 26.6 | 1 (1) | 0% | 58% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | First governor | 59.54 | 48 | 2 of 59 | 7.2 | 11.7 | 1 (1) | 0% | 49% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | Old | 40.27 | 0 | 24 of 59 | 5.6 | 31.9 | 1 (1) | 0% | 30% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | First governor | 58.47 | 43 | 7 of 59 | 8.0 | 12.7 | 1 (0.72) | 9% | 48% |

Other sessions took up to 64% of the GPU, 30% or more in twelve of the fifteen runs that have a figure, and nearly all of its memory. Two runs of the old build lost the WebGPU device for want of memory and finished on WebGL 2, and the desktop full-screen run of the first governor ended with no viewer. In the backbone run the first governor drew 90% of the frames below full size and 45% at its lower bound of 60% of each edge, for up to 15 seconds on end. The frames were no faster for it: 13.5 ms at the median at the lower bound against 11.0 ms in full. The trace showed why. At its lower bound every run of late frames counted as a reduction, although nothing could be taken, and restarted the count towards the next weighing. The size was not reviewed while late frames kept coming.

*GPU shared with a second browser of the test's own, one minute a view*

About half of the GPU:

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Time to leave the GPU, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | First governor | 58.50 | 47 | 10 of 59 | 10.6 | 28.3 | 1 (0.77) | 6% | 56% |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Reworked | 49.70 | 35 | 53 of 59 | 23.4 | 52.1 | 1 (0.64) | 2% | 54% |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | First governor, second run | 59.59 | 57 | 1 of 59 | 12.7 | 25.5 | 0.6 (0.6) | 100% | 44% |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Reworked, second run | 59.82 | 53 | 1 of 59 | 12.0 | 15.6 | 1 (1) | 0% | 23% |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | First governor | 59.57 | 57 | 2 of 59 | 10.0 | 21.1 | 1 (0.72) | 7% | 37% |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | Reworked | 59.59 | 54 | 3 of 59 | 14.1 | 19.4 | 1 (0.6) | 19% | 62% |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | First governor, second run | 59.54 | 57 | 2 of 59 | 12.5 | 24.9 | 0.6 (0.6) | 100% | 48% |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | Reworked, second run | 59.69 | 57 | 2 of 59 | 14.9 | 31.1 | 1 (0.6) | 8% | 46% |

About nine tenths of the GPU:

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Time to leave the GPU, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | First governor | 46.58 | 30 | 39 of 59 | 45.1 | 47.9 | 1 (0.6) | 1% | 88% |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Reworked | 39.06 | 25 | 45 of 59 | 45.6 | 54.0 | 1 (0.6) | 1% | 90% |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | First governor | 40.68 | 32 | 58 of 59 | 35.4 | 36.5 | 0.6 (0.6) | 100% | 92% |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | Reworked | 34.28 | 27 | 57 of 59 | 50.1 | 53.8 | 1 (0.6) | 2% | 90% |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | First governor | 34.84 | 23 | 52 of 59 | 51.0 | 68.3 | 1 (0.3) | 20% | 87% |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Reworked | 54.88 | 30 | 12 of 59 | 29.3 | 36.1 | 0.3 (0.3) | 88% | 89% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | First governor | 57.59 | 42 | 18 of 59 | 23.3 | 36.3 | 1 (0.63) | 1% | 91% |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Reworked | 58.22 | 41 | 12 of 59 | 27.9 | 30.6 | 1 (0.32) | 10% | 85% |

The second browser is headless and draws full-screen passes, 150 or 300 a frame. Its script is not part of the repository. Its share of the GPU drifted during a run, so runs differ more by what it did than by the build. One difference held. The first governor stayed at its lower bound for the whole minute in two of its four runs at half load and in one at nine tenths. The reworked governor returned the pixels each time fewer of them had not made the frames faster. Where the other program leaves too little time for 60 frames a second at any size, a smaller picture can still be somewhat faster: 19 against 26 ms in one episode of the reworked governor's first backbone run at half load. Both governors return such pixels unless the gain reaches 15%. Whether a view held at its lower bound shows more frames under such a load these runs cannot tell. At nine tenths, two runs of the backbone view at the same full size showed 47 and 39 frames a second.

*Without a window again, the two governors back to back*

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Time to leave the GPU, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | First governor | 60.02 | 59 | 0 of 59 | 9.2 | 12.4 | 1 (1) | 0% | 210 |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | Reworked | 60.02 | 59 | 0 of 59 | 9.1 | 12.3 | 1 (1) | 0% | 210 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | First governor | 60.02 | 60 | 0 of 59 | 9.3 | 14.2 | 1 (0.67) | 48% | 758 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Reworked | 59.99 | 58 | 0 of 59 | 12.0 | 14.6 | 1 (0.71) | 0% | 870 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | First governor | 60.00 | 59 | 0 of 59 | 7.4 | 9.6 | 1 (1) | 0% | 210 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | Reworked | 60.02 | 59 | 0 of 59 | 7.8 | 10.1 | 1 (1) | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | First governor | 59.99 | 59 | 0 of 59 | 6.0 | 8.4 | 1 (1) | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Reworked | 60.02 | 59 | 0 of 59 | 6.3 | 7.9 | 1 (1) | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 6× slower | WebGPU | First governor | 59.92 | 58 | 0 of 11 | 6.5 | 8.9 | 1 (1) | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 6× slower | WebGPU | Reworked | 59.75 | 59 | 0 of 11 | 7.0 | 9.7 | 1 (1) | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | First governor | 60.02 | 59 | 0 of 59 | 5.1 | 6.5 | 1 (1) | 0% | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | Reworked | 60.02 | 60 | 0 of 59 | 5.3 | 6.8 | 1 (1) | 0% | 210 |

No run had a second under 58 frames. The ten runs of a minute showed 59.99 to 60.02 frames a second, and the two of 12 seconds 59.92 and 59.75. In the laptop view the first governor drew 48% of the frames below full size and the reworked one none, with a p95 of 14.2 and 14.6 ms.

**Not measured**

No physical phone, tablet or laptop was measured, and no integrated GPU, no browser other than Chromium, no display other than 60 Hz and no remote compute node. The window of the runs "In a window" was on a virtual X display, not on a monitor. The phone, tablet and laptop rows are profiles of viewport, pixel ratio, touch input and CPU slowdown on the workstation. The reworked governor was not measured while other sessions kept the GPU busy, only against a second browser of the test's own. The governor's behaviour on GPUs that are short of time is covered by the unit tests in `pacing.test.ts` and by a simulation with model GPUs. In that simulation a GPU that both saves power and is short of time still had about 4% of its own frames over 16.7 ms.

### The GPU's own clock, 19 December 2026

These runs compare release `c8b80f2` (live) with the build that tells the governor a frame's cost by the GPU's own clock (with the clock). Everything else is as in "In a window": one minute a view in a window on an X server of the run's own, Chromium 156 with ANGLE on Vulkan and direct presentation, the RTX 4090 workstation, the two builds one after the other for each view. The script read the GPU's clock itself in every run of either build (`LIGANDRY_GPU_CLOCK=1`), so each row has two times for the same frames: the time until the browser said a frame was finished, which is what the live build's governor reads, and the time the GPU worked on it.

**In a window, the GPU otherwise idle**

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Time until the browser said the frame was finished, p50 (ms) | p95 | GPU's own time, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU, mean (most in a second) | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | Live | 59.95 | 57 | 1 of 59 | 12.9 | 18.0 | 3.0 | 5.4 | 0.94 (0.6) | 82% | 0% (0%) | 405 |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | With the clock | 59.95 | 58 | 0 of 59 | 12.4 | 18.1 | 2.6 | 5.7 | 1 (1) | 0% | 0% (0%) | 675 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Live | 59.99 | 58 | 0 of 59 | 14.4 | 26.6 | 0.8 | 0.9 | 1 (0.69) | 4% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | With the clock | 60.02 | 59 | 0 of 59 | 14.0 | 15.8 | 0.8 | 0.9 | 1 (1) | 0% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | Live | 59.97 | 57 | 1 of 59 | 11.7 | 14.1 | 1.2 | 1.7 | 1 (1) | 0% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | With the clock | 59.95 | 56 | 1 of 59 | 11.5 | 13.4 | 1.3 | 3.1 | 1 (1) | 0% | 0% (0%) | 210 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Live | 59.97 | 58 | 0 of 59 | 13.0 | 18.5 | 3.3 | 4.6 | 0.57 (0.44) | 100% | 0% (0%) | 210 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | With the clock | 60.02 | 59 | 0 of 59 | 14.8 | 18.7 | 9.1 | 10.2 | 1 (1) | 0% | 0% (0%) | 945 |
| Laptop, 1440 × 900 at 2×, in the page, probe | WebGPU | Live | 60.00 | 58 | 0 of 59 | 12.3 | 16.0 | 4.8 | 5.9 | 0.83 (0.74) | 86% | 0% (0%) | 300 |
| Laptop, 1440 × 900 at 2×, in the page, probe | WebGPU | With the clock | 59.97 | 57 | 1 of 59 | 10.3 | 18.8 | 4.2 | 9.0 | 1 (1) | 0% | 0% (0%) | 720 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | Live | 59.99 | 59 | 0 of 59 | 11.0 | 14.1 | 4.3 | 4.9 | 1 (1) | 0% | 0% (0%) | 210 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | With the clock | 60.00 | 59 | 0 of 59 | 11.0 | 14.1 | 4.3 | 4.9 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Live | 59.95 | 59 | 0 of 59 | 6.6 | 9.9 | 1.5 | 1.7 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | With the clock | 59.95 | 59 | 0 of 59 | 7.8 | 9.2 | 1.5 | 1.6 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | Live | 60.02 | 59 | 0 of 59 | 4.3 | 7.2 | – | – | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | With the clock | 59.99 | 59 | 0 of 59 | 4.4 | 7.4 | – | – | 1 (1) | 0% | 0% (0%) | 210 |

The same views again later, the builds in the other order:

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Time until the browser said the frame was finished, p50 (ms) | p95 | GPU's own time, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU, mean (most in a second) | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | With the clock | 60.02 | 59 | 0 of 59 | 10.7 | 16.3 | 2.7 | 6.2 | 1 (1) | 0% | 0% (0%) | 675 |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | Live | 60.02 | 60 | 0 of 59 | 12.8 | 18.3 | 3.5 | 5.6 | 0.85 (0.73) | 62% | 0% (0%) | 330 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | With the clock | 59.99 | 58 | 0 of 59 | 13.9 | 16.3 | 0.8 | 0.9 | 1 (1) | 0% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Live | 59.95 | 56 | 1 of 59 | 14.9 | 18.9 | 0.8 | 0.9 | 1 (0.69) | 3% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | With the clock | 59.97 | 59 | 0 of 59 | 11.9 | 14.3 | 1.2 | 1.7 | 1 (1) | 0% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | Live | 59.95 | 55 | 1 of 59 | 11.9 | 13.9 | 1.3 | 3.2 | 1 (1) | 0% | 0% (0%) | 210 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | With the clock | 59.99 | 58 | 0 of 59 | 14.6 | 19.3 | 8.7 | 10.1 | 1 (0.61) | 2% | 0% (0%) | 915 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Live | 59.94 | 57 | 1 of 59 | 12.0 | 18.9 | 2.7 | 6.3 | 0.67 (0.44) | 100% | 0% (0%) | 570 |
| Laptop, 1440 × 900 at 2×, in the page, probe | WebGPU | With the clock | 59.90 | 58 | 0 of 59 | 11.8 | 23.2 | 3.9 | 8.3 | 1 (1) | 0% | 0% (0%) | 765 |
| Laptop, 1440 × 900 at 2×, in the page, probe | WebGPU | Live | 59.95 | 58 | 0 of 59 | 11.5 | 18.4 | 3.5 | 6.9 | 0.81 (0.6) | 81% | 0% (0%) | 330 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | With the clock | 60.00 | 59 | 0 of 59 | 10.6 | 14.1 | 3.6 | 5.8 | 1 (1) | 0% | 0% (0%) | 210 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | Live | 60.00 | 59 | 0 of 59 | 11.0 | 13.2 | 4.4 | 4.9 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | With the clock | 59.97 | 58 | 0 of 59 | 8.0 | 9.3 | 1.5 | 1.7 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Live | 60.02 | 59 | 0 of 59 | 8.4 | 10.2 | 1.5 | 1.8 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | With the clock | 60.02 | 59 | 0 of 59 | 4.2 | 7.2 | – | – | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | Live | 60.00 | 59 | 0 of 59 | 5.6 | 7.4 | – | – | 1 (1) | 0% | 0% (0%) | 210 |

Over the sixteen runs of each build the live build showed 59.98 frames a second with 5 of 944 seconds under 58 frames, and the build with the clock 59.98 with 2 of 944. The live build drew a view below full size for at least 1% of its frames in 8 of the sixteen runs, and for 62 to 100% of the frames in the six runs of the three heaviest views (the laptop profile twice and the desktop in full screen). With the clock that happened in 1 run, for 2% of the frames at most, and for 0 to 2% in those six. The GPU's own time was 0.8 to 9.1 ms at the median of a run and 10.2 ms at most at p95, in every one of these runs. The browser said the same frames were finished after 6.6 to 14.9 ms at the median. The difference between the two times was never under 1.8 ms for a frame, and 5.3 to 14.1 ms at the median of a run. The governor's 3 ms allowance is about the least of these differences (1.8 to 4.9 ms over the runs). By the browser's time the p95 of a run was under 16.7 ms in 9 (live) and 11 (with the clock) of the sixteen runs. By the GPU's own time it was 10.2 ms at most in every run. The browser's time follows the display and not the picture's size.

**A slower GPU, emulated**

`LIGANDRY_GPU_SLOW` adds a pass of so many steps for each pixel of the canvas to every frame, inside the frame's own commands. The work shrinks when the view is drawn smaller, so this is a GPU that fewer pixels do help. It is still the RTX 4090, whose driver changes its clock with the load, and never a measurement of a slow GPU.

| View | Steps for each pixel | Build | Shown per second | Slowest second | Seconds under 58 | Time until the browser said the frame was finished, p50 (ms) | p95 | GPU's own time, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU, mean (most in a second) | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | 8,000 | Live | 59.49 | 42 | 2 of 59 | 19.1 | 26.4 | 8.0 | 8.6 | 0.6 (0.6) | 98% | 0% (0%) | 885 |
| Desktop, 1920 × 1080 at 1×, full screen, probe | 8,000 | With the clock | 59.77 | 56 | 4 of 59 | 19.2 | 25.9 | 8.0 | 8.9 | 0.6 (0.6) | 100% | 0% (0%) | 885 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | 10,000 | Live | 60.02 | 60 | 0 of 59 | 14.4 | 15.8 | 7.2 | 7.5 | 0.67 (0.6) | 100% | 0% (0%) | 810 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | 10,000 | With the clock | 59.92 | 59 | 0 of 59 | 17.1 | 25.0 | 7.2 | 8.4 | 0.67 (0.6) | 100% | 0% (0%) | 795 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | 16,000 | Live | 59.45 | 46 | 1 of 59 | 22.8 | 26.2 | 8.0 | 8.8 | 0.6 (0.6) | 99% | 0% (0%) | 885 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | 16,000 | With the clock | 59.67 | 57 | 1 of 59 | 19.9 | 25.8 | 8.1 | 8.8 | 0.6 (0.6) | 100% | 0% (0%) | 870 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | 30,000 | Live | 47.01 | 43 | 59 of 59 | 31.0 | 43.1 | 12.7 | 13.9 | 0.6 (0.6) | 100% | 0% (0%) | 1050 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | 30,000 | With the clock | 50.15 | 45 | 58 of 59 | 31.7 | 46.0 | 12.7 | 13.6 | 0.6 (0.6) | 100% | 0% (0%) | 1065 |
| Laptop, 1440 × 900 at 2×, full screen, probe | 4,000 | Live | 59.97 | 58 | 0 of 59 | 13.8 | 18.5 | 6.7 | 7.4 | 0.46 (0.34) | 100% | 0% (0%) | 780 |
| Laptop, 1440 × 900 at 2×, full screen, probe | 4,000 | With the clock | 59.69 | 55 | 2 of 59 | 15.6 | 24.2 | 8.6 | 9.9 | 0.56 (0.38) | 100% | 0% (0%) | 870 |
| Laptop, 1440 × 900 at 2×, full screen, probe | 8,000 | Live | 56.32 | 21 | 11 of 59 | 15.1 | 22.3 | 6.3 | 6.7 | 0.3 (0.3) | 94% | 0% (0%) | 735 |
| Laptop, 1440 × 900 at 2×, full screen, probe | 8,000 | With the clock | 59.85 | 56 | 1 of 59 | 15.9 | 22.8 | 7.1 | 9.3 | 0.34 (0.3) | 100% | 0% (0%) | 780 |

The two builds show 57.04 (live) and 58.18 (with the clock) frames a second over the six views, with 73 and 66 of 354 seconds under 58 frames. Both draw every one of these views below full size for nearly all of the minute.

Three earlier versions of the rule were measured and replaced before any release, and each left a part of the present one. The first used the clock alone. At 16,000 steps it settled at 68% of each edge, where the GPU spent 9.3 ms on a frame at the median. The browser answered 88% of those frames after the next one had been asked for, and the view showed 58.53 frames a second with 5 of 29 seconds under 58, against 59.44 and 1 for the live build at 60% of each edge. So the clock is believed only while the answers keep up. The second counted more time for the browser while the answers were behind, and still measured a late frame by the GPU's own time. At 30,000 steps the driver had raised the clock to 2,520 MHz when the count began, and the whole view took the GPU 13.6 to 14.6 ms. The governor cut the view to 71% of each edge and the GPU's time fell to 7.0 to 7.4 ms. After 0.58 seconds the same smaller view took 13.5 to 14.8 ms again, because the driver had lowered the clock (1,185 MHz at its next reading). The governor read that fewer pixels had made the frames no faster, gave them back and looked away. The view stayed at full size for 9.3 seconds at 25 to 27 frames a second before it was cut for good. The browser's answers had shown what the cut gained: 24 to 78 ms for the whole view, 15.6 ms at the median for the smaller one, and 27 to 44 ms once the clock had fallen. So a late frame costs what the browser said. The third took the answers to be behind after eight late ones in a row. In the laptop view in full screen the answers come late in runs of up to 22 frames while no second shows fewer than 59 frames, and that version drew the view below full size for 74% of a minute. So the count has to reach 24.

**Without a window**

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Time until the browser said the frame was finished, p50 (ms) | p95 | GPU's own time, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU, mean (most in a second) | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | Live | 60.02 | 59 | 0 of 59 | 9.1 | 12.6 | 5.4 | 7.5 | 1 (1) | 0% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | With the clock | 60.02 | 59 | 0 of 59 | 9.4 | 12.1 | 5.6 | 7.3 | 1 (1) | 0% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Live | 60.02 | 60 | 0 of 59 | 7.5 | 8.4 | 0.8 | 0.9 | 1 (1) | 0% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | With the clock | 60.02 | 60 | 0 of 59 | 6.7 | 8.2 | 0.8 | 0.9 | 1 (1) | 0% | 0% (0%) | 210 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Live | 60.02 | 60 | 0 of 59 | 12.3 | 14.9 | 9.0 | 10.1 | 1 (1) | 0% | 0% (0%) | 855 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | With the clock | 60.02 | 60 | 0 of 59 | 12.2 | 14.5 | 9.0 | 10.2 | 1 (1) | 0% | 0% (0%) | 848 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | Live | 60.02 | 59 | 0 of 59 | 7.8 | 10.0 | 4.5 | 5.4 | 1 (1) | 0% | 0% (0%) | 210 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | With the clock | 60.00 | 59 | 0 of 59 | 7.8 | 10.0 | 4.5 | 5.3 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Live | 60.02 | 59 | 0 of 59 | 5.8 | 7.6 | 1.5 | 1.6 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | With the clock | 60.02 | 59 | 0 of 59 | 6.3 | 7.7 | 1.5 | 1.7 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | Live | 60.00 | 59 | 0 of 59 | 5.5 | 6.6 | – | – | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | With the clock | 60.02 | 59 | 0 of 59 | 4.9 | 6.3 | – | – | 1 (1) | 0% | 0% (0%) | 210 |

Without a window the browser answers 1.4 to 2.2 ms after the GPU has finished at the least, so the two costs are close and the builds behave alike: 60.02 (live) and 60.02 (with the clock) frames a second, 0 and 0 of 354 seconds under 58, and a view below full size for at least 1% of its frames in 0 and 0 of the six runs.

**A browser started without `--enable-unsafe-webgpu`**

Chromium 156 on this workstation offers WebGPU and timestamp queries without that switch, and then rounds the readings to 65,536 ns as it does for any page. Two views in a window, started that way (`LIGANDRY_PLAIN=1`):

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Time until the browser said the frame was finished, p50 (ms) | p95 | GPU's own time, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU, mean (most in a second) | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | Live | 59.87 | 57 | 1 of 59 | 13.2 | 18.4 | 2.6 | 4.4 | 0.84 (0.6) | 100% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | With the clock | 59.99 | 58 | 0 of 59 | 10.9 | 17.9 | 2.8 | 6.1 | 1 (1) | 0% | 0% (0%) | 660 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Live | 59.92 | 58 | 0 of 59 | 12.4 | 16.1 | 3.0 | 5.0 | 0.55 (0.4) | 84% | 0% (0%) | 240 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | With the clock | 59.94 | 58 | 0 of 59 | 14.8 | 19.5 | 8.8 | 10.2 | 1 (0.6) | 26% | 0% (0%) | 930 |

The laptop view in full screen is the heaviest view measured, and with the clock it sits at the edge of the last rule: its answers come late often enough to reach the count of 24 now and then. In the three runs of a minute in these tables it was drawn below full size for 0%, 2% and 26% of the frames, for between a fraction of a second and seven seconds at a time, and showed 59.94 to 60.02 frames a second. The live build drew it below full size for 84 to 100% of the frames.

**After the correction to where the readings are resolved**

The runs above used a build that resolved the two readings into the list heads of the frame. It was corrected afterwards, because Chromium before 149 refuses that for a large view (see "Frame pacing"). The corrected build resolves them into 16 bytes of their own and differs in nothing else. It was run once more against release `c8b80f2`: the eight views in a window, three of the slower-GPU cases and two views without a window.

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Time until the browser said the frame was finished, p50 (ms) | p95 | GPU's own time, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU, mean (most in a second) | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | Before the clock (`c8b80f2`) | 59.95 | 56 | 1 of 59 | 12.7 | 16.1 | 3.1 | 5.1 | 0.94 (0.67) | 99% | 0% (0%) | 315 |
| Desktop, 1920 × 1080 at 1×, full screen, probe | WebGPU | Corrected | 59.99 | 58 | 0 of 59 | 10.8 | 18.2 | 2.7 | 6.2 | 1 (1) | 0% | 0% (0%) | 675 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Before the clock (`c8b80f2`) | 59.95 | 56 | 1 of 59 | 13.8 | 15.2 | 0.8 | 0.9 | 1 (0.73) | 3% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, backbone | WebGPU | Corrected | 60.00 | 59 | 0 of 59 | 13.9 | 15.0 | 0.8 | 0.9 | 1 (1) | 0% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | Before the clock (`c8b80f2`) | 59.94 | 55 | 1 of 59 | 10.9 | 13.1 | 1.3 | 2.1 | 1 (1) | 0% | 0% (0%) | 210 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | WebGPU | Corrected | 60.00 | 59 | 0 of 59 | 10.9 | 13.2 | 1.3 | 2.3 | 1 (1) | 0% | 0% (0%) | 210 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Before the clock (`c8b80f2`) | 59.94 | 57 | 1 of 59 | 11.5 | 18.4 | 3.2 | 9.3 | 0.74 (0.34) | 65% | 0% (0%) | 405 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Corrected | 60.00 | 59 | 0 of 59 | 15.9 | 23.4 | 8.3 | 9.7 | 1 (0.64) | 10% | 0% (0%) | 855 |
| Laptop, 1440 × 900 at 2×, in the page, probe | WebGPU | Before the clock (`c8b80f2`) | 60.00 | 59 | 0 of 59 | 12.4 | 15.6 | 4.9 | 5.5 | 0.83 (0.66) | 94% | 0% (0%) | 285 |
| Laptop, 1440 × 900 at 2×, in the page, probe | WebGPU | Corrected | 59.74 | 58 | 0 of 59 | 12.9 | 24.2 | 3.8 | 8.2 | 1 (1) | 0% | 0% (0%) | 780 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | Before the clock (`c8b80f2`) | 60.00 | 59 | 0 of 59 | 10.9 | 13.5 | 4.5 | 5.0 | 1 (1) | 0% | 0% (0%) | 210 |
| Tablet, 820 × 1180 at 2×, in the page, probe, CPU 2× slower | WebGPU | Corrected | 60.02 | 59 | 0 of 59 | 10.9 | 12.9 | 4.5 | 5.0 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Before the clock (`c8b80f2`) | 59.97 | 59 | 0 of 59 | 6.9 | 9.1 | 1.5 | 1.6 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Corrected | 60.00 | 59 | 0 of 59 | 8.1 | 9.6 | 1.5 | 1.7 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | Before the clock (`c8b80f2`) | 60.00 | 59 | 0 of 59 | 5.9 | 7.3 | – | – | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGL 2 | Corrected | 60.02 | 59 | 0 of 59 | 4.4 | 7.3 | – | – | 1 (1) | 0% | 0% (0%) | 210 |

| View | Steps for each pixel | Build | Shown per second | Slowest second | Seconds under 58 | Time until the browser said the frame was finished, p50 (ms) | p95 | GPU's own time, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU, mean (most in a second) | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Desktop, 1920 × 1080 at 1×, in the page, probe | 16,000 | Before the clock (`c8b80f2`) | 59.79 | 56 | 1 of 59 | 24.1 | 26.4 | 8.1 | 8.8 | 0.6 (0.6) | 100% | 0% (0%) | 885 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | 16,000 | Corrected | 59.24 | 56 | 5 of 59 | 20.0 | 28.4 | 8.2 | 9.8 | 0.6 (0.6) | 100% | 0% (0%) | 885 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | 30,000 | Before the clock (`c8b80f2`) | 50.02 | 47 | 58 of 59 | 31.9 | 43.9 | 12.7 | 13.4 | 0.6 (0.6) | 100% | 0% (0%) | 1065 |
| Desktop, 1920 × 1080 at 1×, in the page, probe | 30,000 | Corrected | 49.20 | 47 | 59 of 59 | 32.5 | 44.4 | 12.8 | 13.4 | 0.6 (0.6) | 99% | 0% (0%) | 1065 |
| Laptop, 1440 × 900 at 2×, full screen, probe | 8,000 | Before the clock (`c8b80f2`) | 57.17 | 27 | 8 of 59 | 15.0 | 23.9 | 6.3 | 7.1 | 0.3 (0.3) | 95% | 0% (0%) | 720 |
| Laptop, 1440 × 900 at 2×, full screen, probe | 8,000 | Corrected | 59.92 | 54 | 1 of 59 | 15.8 | 22.3 | 6.5 | 9.1 | 0.37 (0.3) | 100% | 0% (0%) | 780 |

| View | Renderer | Build | Shown per second | Slowest second | Seconds under 58 | Time until the browser said the frame was finished, p50 (ms) | p95 | GPU's own time, p50 (ms) | p95 | Motion scale, median (lowest) | Frames below full size | Other programs on the GPU, mean (most in a second) | GPU clock (MHz) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Before the clock (`c8b80f2`) | 60.00 | 59 | 0 of 59 | 12.0 | 14.6 | 8.9 | 10.2 | 1 (0.75) | 2% | 0% (0%) | 832 |
| Laptop, 1440 × 900 at 2×, full screen, probe | WebGPU | Corrected | 60.02 | 59 | 0 of 59 | 12.0 | 14.1 | 8.3 | 9.6 | 1 (1) | 0% | 0% (0%) | 795 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Before the clock (`c8b80f2`) | 60.02 | 59 | 0 of 59 | 6.5 | 8.1 | 1.5 | 2.6 | 1 (1) | 0% | 0% (0%) | 210 |
| Phone, 390 × 844 at 3×, in the page, probe, CPU 4× slower | WebGPU | Corrected | 60.02 | 59 | 0 of 59 | 6.5 | 7.7 | 1.5 | 1.7 | 1 (1) | 0% | 0% (0%) | 210 |

In the window the corrected build showed 59.97 frames a second over the eight views with 0 of 472 seconds under 58 frames, and the release before the clock 59.97 with 4. A view was below full size for 1% of its frames or more in 1 of the corrected build's eight runs (0 to 10% in the three heaviest views) and in 4 of the other's (65 to 99%). On the three slower-GPU cases the two showed 56.12 and 55.66 frames a second, with 65 and 67 of 177 seconds under 58. Without a window both showed 60.00 to 60.02 frames a second, with 0% (corrected) and 0 to 2% (before the clock) of the frames below full size.

**Not measured**

The window was on a virtual X display, not on a monitor: how a browser on a real display times its answers was not measured, and neither was any display other than 60 Hz. No phone, tablet, laptop or integrated GPU was measured, no browser other than Chromium 156, and no device whose timestamp queries are missing, coarse or wrong. The slower GPU is an emulation on the workstation's own card. The runs with another program on the GPU were not repeated with this build, except where a run notes one in its row.

### Transparency checks

The 16-layer centre pixel was RGBA (218, 123, 89, 255) on NVIDIA copy and direct paths and SwiftShader, matching the CPU reference. Reversing draw order changed zero bytes. A dense 16-layer image triggered a 2 × 2 retry and was presented once. The dense draw-order comparison and the lit 3 × 3 seam check both changed zero bytes. All 140 partially covered pixels in the silhouette check matched the independent calculation within one alpha level out of 255. The scene replay was byte-identical.
