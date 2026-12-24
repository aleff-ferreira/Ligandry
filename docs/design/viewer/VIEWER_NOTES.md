# The 3D viewer: build notes (2026-11-21, milestone M2 of the GUI redesign; second round the same day)

The SVG point-and-line projection that stood in for the viewer is replaced by a real WebGL 2 renderer. `ViewerShell` keeps
its props and every behaviour the spec already promised; what changed is what is drawn, how it moves and how it is
checked. Nothing here sends data anywhere: the scene is built in the browser from the text the page already holds.

Round 2 finished everything round 1 listed as "not done"; the one item that could not be done honestly then (the frozen-bond
overlay) was built the same day once the server could place the audit's bonds on a pose, and is described below with the evidence
that it places them correctly. What was built is under "Tools", the decisions under "Decisions that are not obvious".

## What a person sees

| Layer | Drawn as | Colour | Source |
|---|---|---|---|
| Receptor backbone | one seamless ribbon through every C-alpha: a round tube on a coil, a slender band on a helix and on a strand (with an arrowhead), the classes from the backbone's hydrogen bonds (Kabsch and Sander) or, for a trace of C-alphas, from their distances | neutral tints only, one per chain (UX_SPEC 4.1) | ATOM records |
| Pocket residues | thin ball-and-stick, heavy atoms only, every bond a single stick (a protein file states no orders): every residue within 4.5 Å of a docked ligand atom and every residue inside the search box; at most 400, the nearest to the focus, and the page says so | neutral carbon, element-coloured hetero atoms | ATOM records |
| Cofactors, metals, ions | sticks and balls; orders drawn where a `CONECT` record states them | tan carbon, element colours | HETATM records, waters dropped |
| Docked pose | ball-and-stick; hydrogens on carbon are not drawn, polar ones are; **bond orders as the pose file states them** (below) | carbons take the engine's accent (`--eng-*`), so two engines can be told apart (6.5) | `poses` prop |
| Search box | twelve thin edges, faint faces, ghosted where they pass behind an atom; six face handles and a centre handle | box tint | `box` prop |
| Surface (toolbar toggle) | the van der Waals contact surface as dots, computed in slices with a progress readout; "a drawing aid, not a measured area" is printed | dim neutral | receptor |
| Stage | a faint graticule (the `--grid-*` tokens), a vignette, depth cueing toward the background, a soft edge on every object | tokens | |

Overlays, all in angstroms: a scale bar in a small glass chip (1, 2, 5, 10, 20, 50 Å ... at the focus plane), an axis triad,
a readout (`Box 30.0 × 26.3 × 26.3 Å / Centre 58.99, 58.47, 49.19 Å`, which follows a drag live, then `Distance 6.39 Å` or
`Angle 109.5°` for a measurement), and a tooltip under the pointer or beside the keyboard's atom
(`C CD · GLU 18 B · 55.26, 63.45, 45.46 Å`).

The receptor in front of the focus plane fades out (a dithered slab). A pocket buried in a 15,000-atom protein is otherwise
hidden behind the protein; with the slab the pocket is always in view and nothing is clipped hard.

Toolbar, left to right: `Surface`, `Measure`, `Save image`, `Copy link`, `Full screen` (only where the browser has the API) and
`Keys`. At 390 px the six buttons stack two to a row so they never sit over the readout; at `@sm` and up they are one row.
The three that open something (`Measure`, `Save image`, `Keys`) open a small panel inside the stage, not a portal, so the
panels also work in full screen; one panel is open at a time, a click outside or `Escape` closes it and returns focus to its
button.

## Tools

1. **Measure.** One toolbar control, `Measure`, opens a panel with a two-way switch (`Distance` | `Angle`), one line saying how
   many atoms to pick, and `Clear`. Distance takes two atoms, angle three, measured **at the second** (the vertex), and the
   number is in the readout (`Distance 6.39 Å`, `Angle 109.5°`; two decimals for Å, one for degrees) and in the live region
   (`Angle 122.5 degrees at C C2 benznidazole-1, between N N1 benznidazole-1 and O O3 benznidazole-1.`; a protein atom reads `C CD GLU 18 B`, with its chain). A pick after a complete measurement starts a new one;
   changing the switch clears the picks without a sentence. Picking the same atom twice makes no angle and says so
   (`These picks do not make an angle: two of them are the same atom.`). Picked atoms get a halo in the selection layer and
   the arms are solid cylinders in the box layer (never faded). `Escape` clears.
2. **Keyboard atoms.** `]` (or `.`) steps to the next atom and `[` (or `,`) to the previous: the atoms of the shown poses first,
   in file order, then the pocket's atoms nearest the focus first; stepping wraps. The atom is ringed in the focus colour, its
   tooltip sits beside it, and the live region says `Atom 3 of 118: benznidazole-1 · O O3 · 55.60, 57.58, 46.35 Å` (a pocket atom reads
   `N N · ILE 339 B · 59.25, 69.58, 46.09 Å`). An atom outside the view is brought in by moving the focus to it; the angles and the
   distance stay. `Enter` or `M` adds the ringed atom to the measurement (the pointer and the keys fill the same list).
   `Escape` clears, in this order: an open panel, then the picks and the ring, then the focus. All of it is in the `?` list.
3. **Full screen.** The Fullscreen API on the viewer frame (stage, legend and caption). The button is `aria-pressed`, follows
   `fullscreenchange` (so the browser's own `Escape` is picked up), the stage takes the screen (`flex-1`, no aspect ratio) and
   the renderer resizes with it; the viewer leaves full screen when it unmounts. Where `document.fullscreenEnabled` is false
   the button is not rendered at all.
4. **Four images** from a menu on `Save image` (the pixels are made in the browser, never sent):

   | Item | File | What it is |
   |---|---|---|
   | Theme background | `ligandry-3d-view.png` | the canvas as it is |
   | Transparent background | `ligandry-3d-view-transparent.png` | cut out, in the colours on screen |
   | White background | `ligandry-3d-view-white.png` | the light theme's colours, on white, at the screen's pixel ratio |
   | Publication | `ligandry-3d-view-publication.png` | white, twice the pixels, a scale bar in the picture, no controls, no selection halos |

   The three that are not the canvas are drawn again off screen into a multisampled framebuffer and read back
   (`Renderer.renderToPixels`). The publication ratio is `min(2, 4096 / longest CSS edge, the GPU's largest target)` and never
   below 1. The message `Preparing the image...` shows after two paints, then `Image saved.`; a failure says
   `The image could not be made in this browser.` and nothing is downloaded.
5. **Copy link.** Copies the page's address (on the molecule page that includes `?pose=`, see below); the button's name and
   tooltip say `Copy link to this page (the camera is not included)`; the live region says `Link copied`, or, where the
   clipboard refuses, `The link could not be copied. Copy it from the address bar.`
6. **Bond orders.** `MoleculePage` no longer converts the pose SDF to HETATM text: the first record of the SDF goes to the viewer
   as it is. Orders are drawn only where the file states them: the SDF bond column (1, 2, 3, 4 = aromatic; query types count as
   single), a PDB `CONECT` record repeated for a pair (so 2 or 3). Double = two parallel sticks, triple = three, aromatic = a
   thick stick beside a thin one; the offset is in the plane of the bond's neighbours (a heavy neighbour, else any
   perpendicular), so a ring's double bonds sit inside the ring. The caption says which it is: `Double and triple bonds are drawn
   as two and three parallel sticks, aromatic bonds as a thick stick beside a thin one.` or `This pose file states no bond
   orders, so every bond is drawn as a single stick.` (a PDBQT or a distance-perceived pose).
7. **The audit's bond roles on the pose** (`Free and frozen bonds`, section below): the plan for the molecule drawn as shapes, off
   until asked for, disabled with the server's reason in words where it cannot be placed.
8. **Hardware honesty.** The controller reads `WEBGL_debug_renderer_info`; the shell prints one calm line under the legend when
   the renderer's name says it is software, and the Doctor has a measured row for it (below).

`?pose=` on the molecule page: the chosen pose is written to the address with `history.replaceState` (the Back button is not
filled with every click) and read on load, so a copied link opens the same pose. The camera is not in the link, and the
tooltip says so.

## Files (`apps/web/src/shared/viewer/`)

Always loaded (about 9.3 kB gzip, in the `viewer-*` chunk): `ViewerShell.tsx` (frame, controls under the canvas, legend, text
twin, the caption sentences, the bond-roles control and its key), `ViewerStage.tsx` (the focusable region, canvas, overlays, toolbar, the three
panels), `box.ts`, `pdb.ts`, `snapshot.ts` (the pure arithmetic of the images), `types.ts`, `limits.ts`, `browserCheck.ts` (a
dynamic import of the Doctor's test).

Lazy, loaded only when a viewer opens: the controller chunk `webgl-viewer-*` (10.6 kB gzip) and the renderer chunk `renderer-*`
(16.5 kB gzip) that the bundler split out because the Doctor's drawing test shares it. Together 27.2 kB gzip, budget 30.
The test's own chunk `benchmark-*` is 2.2 kB gzip and loads only on the Doctor.

| Module | Job | Tested by |
|---|---|---|
| `webgl-viewer.ts` | the controller: context, scene from props, camera rig, pose fades, picking, measuring, the keyboard walk, box drag, overlays, images, theme, lost context | `e2e/specs/viewer`, `ViewerShell.test.tsx` (against a recorder) |
| `gl/renderer.ts`, `gl/shaders.ts`, `gl/frame.ts` | programs, buffers, the frame: backdrop, impostor spheres, cylinders (two meshes), dots, box; off-screen targets; the pure `makeFrame` the controller and the Doctor's test both use | `e2e/specs/viewer` (a real context) |
| `gl/info.ts` | the renderer's name and whether it says software | `info.test.ts` |
| `scene.ts`, `bondshape.ts` | structures to instances (spheres, cylinders, picks), pocket selection, poses, bond orders as parallel sticks | `scene.test.ts`, `bondshape.test.ts` |
| `structure.ts`, `elements.ts`, `bonds.ts` | PDB, PDBQT and V2000 SDF reader with the stated orders; elements; bonds from distances | `structure.test.ts`, `bonds.test.ts` |
| `measure.ts` | the angle, the measurement of a pick list, the order of the keyboard walk | `measure.test.ts` |
| `snapshot.ts` | pixel size of each image, matting, flipping rows, opaque alpha, file names, the scale bar's box | `snapshot.test.ts` |
| `benchmark.ts` | the Doctor's drawing test with every browser call injected | `benchmark.test.ts` |
| `ribbon.ts`, `secondary.ts`, `surface.ts` | the ribbon through the C-alphas and the class of each residue; the dot surface | `ribbon.test.ts`, `secondary.test.ts`, `surface.test.ts` |
| `contacts.ts` | where the server's contact pairs lie in the files, the dashes of a line, the camera that shows a contact | `contacts.test.ts` |
| `camera.ts`, `boxDrag.ts`, `picking.ts`, `overlay.ts`, `tween.ts`, `math.ts` | turntable camera, projection, rays, drag mathematics, scale bar, damping | one test file each |
| `color.ts`, `palette.ts` | colour parsing, OKLCH, the CSS reader, the palette slots | `color.test.ts` |
| `fixtures.ts` | two helices, a zinc, a ligand as PDB and as SDF with stated orders, and a 3,600-atom bundle of helices, built in code | |

Outside `shared/viewer`: `features/doctor/browserRow.ts` (+ test) turns the test's report into the row; `DoctorPage.tsx` shows
it.

## Decisions that are not obvious

- **Atoms are ray-cast impostors, bonds and the backbone are instanced cylinders.** Exact silhouettes and depth at any zoom
  from four vertices per atom; one program each; picking is a ray against the same sphere list on the CPU (no picking pass).
  The backbone uses a lighter cylinder mesh (8 sides, 2 rings, one colour): the first version drew it with the bond mesh and a
  frame cost about three times more in software rendering.
- **Colour is a palette slot, never a literal.** Every instance carries a slot; theme changes re-read the tokens (hex, rgb or a
  system colour through a probe element) and upload one array. Forced colours draw in the system ink with no hue, and the
  legend keeps shapes and text. Element hues are OKLCH at one lightness per theme and each clears 3:1 against the stage (a test).
- **One drag is one edit.** The box shown during a drag is local; the page's `onBoxChange` is called once, at release. The
  page pushes one undo entry per call and patches the draft, so calling it per pointer move would fill the undo stack and
  flood the server. The readout in the canvas is live; the six numeric fields follow through `onBoxPreview`.
- **The wheel zooms only once the view has focus** (a click gives it) or with Ctrl, which is how a trackpad pinch arrives. A
  viewer inside a long page must not swallow the page's scroll.
- **Nothing loops.** The controller draws on demand: while the camera glides, a pose fades, a drag is in progress or the
  surface is being computed. An idle viewer draws no frame (a test counts them), a hidden or off-screen one draws nothing, and
  under reduced motion (the setting or the system) the camera cuts and fades jump.
- **The numeric panel and the handle buttons are unchanged and are the accessible path.** The 3D handles are a pointer
  enhancement (aria-hidden). The canvas is `role="img"` named `3D structure view`; the region around it is focusable with its
  own label and `aria-describedby` pointing at the key list and at a sentence that says what is drawn.
- **A lost context shows the existing fallback sentence** over the canvas and comes back when the browser restores it; a context
  that cannot be created at all shows the same block the no-WebGL-2 case always showed.
- **Transparency by difference matting, not by a transparent canvas.** The view is drawn over white and over black; a pixel the
  same in both is opaque, one that differs by the whole range is clear, and between the two the difference is the coverage
  (colour = the black render divided by it). That keeps antialiased edges, the box's faint faces and depth cueing right without
  the renderer knowing it is making a cut-out, and it needs no premultiplied-alpha path.
- **White and publication use a print palette**, built from the light theme's tokens (`themeColors.light`), because the dark
  theme's colours are chosen for a dark stage and would wash out on paper. `Transparent` keeps the colours on screen (the
  menu says so): choose the theme that matches the slide.
- **An opaque image is forced opaque** (`withFullAlpha`). The first run of the new test showed a minimum alpha of 158 in the
  white and publication images: in a multisampled target an antialiased edge keeps the fragment's own alpha, which is not
  coverage of the picture, and it would show as a pale halo on a coloured page. The canvas never had the problem (it is created
  without alpha).
- **The panels are inline, not portals,** so they are inside the element that goes full screen.
- **Orders are drawn only where the file states them, and only on the ligand and cofactors.** A protein file states none for its
  residues, so the pocket sticks stay single; drawing double bonds there would be a guess presented as data.
- **A software renderer is claimed only from its name,** never from speed: the regular expression is `swiftshader`, `llvmpipe`,
  `softpipe`, `lavapipe`, `microsoft basic render`, `warp`, `software`. A masked renderer string (some browsers hide it) makes no
  claim in the viewer. The Doctor's row measures time as well, so a slow, unnamed renderer is still reported as slow.

## The audit's bond roles on the pose

`Free and frozen bonds` (5.10) draws the audit's plan for the molecule on the pose: which bonds were free (the engine may turn them),
frozen (could turn, are held still), fixed by the person, or cut. **It is the plan, not a measurement of this pose**: the page, the
key and the contract (`bond_roles.measured` is always false) say so; the measured check (I11) is a separate chip under the viewer (`frozen_check`, API_CONTRACT 9.2).

**Why it was declined at first, and what changed.** The audit's atom numbers are the prepared molecule's (RDKit's order after Meeko);
the pose SDF is built from the template SMILES of the PDBQT (AutoDock-GPU, Vina-GPU) or follows the input file (GNINA); no file
carries the map between the orders. On the repository's own GNINA fixture the SDF's atoms are in another order than its prepared PDBQT:
copying the numbers would have put two of the five free bonds on the wrong pair of atoms. A highlight on a bond that did not turn is
worse than none, so nothing was drawn. The server (`ligandry/atom_map.py`, API_CONTRACT 9.2 `bond_roles`) now matches the molecule's
graph in the audit's drawing to the pose's (heavy atoms and the polar hydrogens, which both files carry; heavy atoms alone when
the files' hydrogens differ), certifies one explicit isomorphism, and sends each bond as a pair of the pose's own atoms with the
number of atoms of the file it counts. A bond whose identical twin has another role is left out and counted (`ambiguous`).

**The evidence that the placement is right** (`tests/test_atom_map.py`, `tests/test_poses.py`): on six real molecules prepared by the
real Meeko (a SMILES written in another atom order, estradiol, a cut macrocycle, erythromycin A, a 9-mer peptide with three carboxylic
acids, adamantane) the free bonds placed on the pose equal, bond for bond, the BRANCH bonds that the PDBQT itself lists, read through
its own `REMARK SMILES IDX`. That is the engine's own record, independent of the audit. Matching the heavy atoms alone left three
acid bonds of the peptide unmarked (two oxygens that differ only by their hydrogen); the polar hydrogens resolve them, and a test
holds the heavy-atom-only answer to "leave out, count, never guess". Any renumbering of the audit gives the same answer (300 random
ones), and a pose of another molecule, an unreadable file, a malformed drawing and a graph too symmetric for the step limit each
answer with a code and mark nothing.

**What the person sees.** One toolbar control, `Free and frozen bonds`, off until asked for (`aria-pressed`; a live-region sentence each
way). Each role is a **shape**, in the neutral inks of the 2D ledger (`--bond-free`, `--bond-frozen`, `--bond-cut`, `--bond-user`),
so it survives forced colours, greyscale and a thumbnail (L12): free = a thick sleeve along the bond with a collar (a barrel) at its
middle; frozen = a thin cross-bar through its middle (two perpendicular bars, so it reads from any side); fixed by you = the cross-bar
with a dot on the end of one bar; cut = a dashed sleeve. Under forced colours all four take the focus colour and the shapes carry
the meaning. The key under the canvas has a glyph and a sentence for each role that occurs, the text twin gains `Marked on the pose
from the audit: 5 free bonds and 1 frozen bond.`, and the note says `The audit's plan for the molecule, drawn on the pose. It is not
measured on this pose. Bonds that cannot twist (double, aromatic, ring) are not marked.` Bonds the server left out as ambiguous
are counted in a sentence. Switching the overlay keeps the camera where the person left it and keeps their picks (it is not a new
scene: `reconcilePoses` reports `rolesOnly`).

**What the viewer refuses.** It draws a role only on the file it was made for (`roles.atoms` equal to the pose's atom count; else
`roles_mismatch` and nothing is drawn) and only on a bond that exists in that file. The control is disabled, with the server's reason
beside it, for a GNINA pose when GNINA read the SDF and chose its own bonds (`ENGINE_CHOSE`), for Boltz-2 and DynamicBind
(`ENGINE_DECIDES`), for a molecule that came as a PDBQT (`NO_AUDIT`), for a pose that does not match its audit (`NO_MATCH`).

**Where it lives.** `roles.ts` (pure geometry: a bond's two atoms in, cylinders and spheres out; counts; the key that rebuilds a
pose when the roles change), `scene.ts` (`buildPose(..., roles)` adds them to the pose's layer, after the sticks), `palette.ts`
(four slots), `webgl-viewer.ts` (`reconcilePoses`, `SceneInfo.roles`), `ViewerShell.tsx` (the control, `RoleKey`, the sentences),
`MoleculePage.tsx` (`poseMetaQuery`: one `?meta=1` request per pose shown). Tests: `roles.test.ts`, `scene.test.ts`, `color.test.ts`,
`ViewerShell.test.tsx`, and the browser specs `viewer.spec.ts` (drawn and hidden again, the camera kept, keyboard, the disabled
reasons, axe, no third-party request). Gallery cells: `roles-available`, `roles-on` (invented roles on the demo molecule),
`moved-bonds-unavailable`.

## Hardware honesty

- `gl/info.ts` reads the unmasked renderer through `WEBGL_debug_renderer_info` (falls back to the masked string) and the
  controller hands it to the shell at creation and after a context restore.
- Under the legend, when the name says software: `This browser draws 3D in software, so moving the view can be slow. Turn on
  hardware acceleration in the browser settings.` With a `Which renderer?` disclosure that prints the browser's own string.
- The Doctor has a group `In this browser` with a button `Check 3D in this browser` (`Check everything` runs it too) and a row
  `3D view in this browser`, evidence `measured_here`. It draws a protein-sized test scene (3,615 atoms: a bundle of helices
  as a tube, a pocket's sticks, a pose and a box) into a canvas that is never shown, 640 × 400, three warm-up frames and thirty
  timed ones (it stops after 8 s once eight are timed), reads a pixel after each draw so the GPU's time is counted, and reports
  the median. Words, from the catalogue: `Works, 3.4 ms per frame on <renderer>.` / `Works, but this browser draws in software
  (about 254 ms per frame). Turn on hardware acceleration in the browser settings.` / `Works, but slowly: ...` (50 ms and over,
  with or without a name) / `WebGL 2 is not available. The 3D view shows its numeric twin instead.` / `The test drawing could
  not run: <reason>.` Nothing is sent: the row is made in the page, and a test asserts every request of the page went to its own
  origin. The context is given back with `WEBGL_lose_context`.
- The `measured here` chip is silent by design (UX_SPEC 2.8 shows chips only for estimates and unverified values); the group's
  note says what it is.

## Measured (this host: headless Chromium 151, SwiftShader, no GPU; other sessions were running, load average 7 to 12 on 24 threads)

- Parse 14,938 atoms (the example protein, TR): 27 ms; scene build: 15 ms; 3,922 spheres and 3,920 tube segments.
- A frame in software rendering while orbiting the molecule page: **148 ms at 1×** (a 1,140 × 544 canvas) and **230 to 242 ms at
  2×** (2,280 × 1,088). No GPU is reachable from headless Chromium on this WSL2 host; the real-hardware numbers below were taken in the Windows Chrome instead.
- The Doctor's test: **213, 252, 255, 274 and 280 ms per frame** in five runs (median 255); three other runs gave 218, 254 and
  279. One run during a burst of other sessions' rendering gave 1,605 ms, which the row printed as it was. The renderer string
  here is `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`, so the row says software,
  as it must. The test scene is deliberately heavier than the pocket view and waits for the GPU each frame, so its number is
  not the viewer's frame time.
- Chunks (gzip): `webgl-viewer` 10.6 kB + `renderer` 16.5 kB = 27.2 kB (budget 30); `viewer` 9.3 kB; `benchmark` 2.2 kB (Doctor
  only); the route chunks together 147.6 of 150 kB (the other streams' work is in that number too; 2.4 kB of headroom is left).
- Tests: 223 unit tests in the viewer, doctor and molecule features (parser and stated orders, bonds, parallel sticks, tube,
  surface, camera, drag, picking, angle and the keyboard order, image arithmetic, renderer info with a stub, the benchmark with
  a fake clock and context, the row's wording, colour and palette contrast in both themes, scene, the shell against a recorder);
  22 Playwright specs on a real canvas (the nine that existed and thirteen new: angle by keys, distance, the
  keyboard walk and its wrap, the key list, four images compared with one another, copy link, full screen, the bond-order
  sentence, the bond roles drawn and their disabled reasons, the software line, `?pose=`, the Doctor row and its raw rows); the gallery entry
  (nine states) passes the gallery's axe pass in both themes and both densities.

## What is not done

- **The measured frozen-bond check (I11) is built, with two limits.** The overlay is the plan; the chip under the viewer is the measurement
  (the dihedral around each declared bond on the prepared PDBQT against the pose, atoms tied by the engine's own record and refused unless
  every element agrees; 1 degree of tolerance, real poses are within 0.11). It is measured when a pose or a molecule's audit is asked for,
  not for every molecule of a screen, and it has run on real AutoDock-GPU, AutoDock Vina 1.2.7 (CPU), Vina-GPU 2.1 (on one small molecule) and GNINA output.
- **The camera is not in the copied link,** by choice (the tooltip says so); the pose is.
- **Real-GPU numbers.** Everything measured here is software rendering. The Doctor row exists so the owner's browser can say what
  it is, not this host.

## Edits the spec needs (UX_SPEC is the parent's)

Section 6.5 was edited in round 2 for everything above. Left for the parent: 7.2 (the Doctor) needs one line for the group `In this
browser` and its row; 10.2 layout row `viewer/` and 10.8 (no Mol* adapter; the box gizmo is first-party code, handles are DOM
elements positioned by projection); 2.2 or 8.8 "camera tween: cut" (implemented in the controller; wheel zoom needs focus).

## Changes outside `shared/viewer`

- `ligandry/messages/ui.json` (+ the generated copy): 112 `ui.viewer.*` ids and 13 `ui.doctor.*` ids (the group and the row).
- `apps/web/.size-limit.json`: the WebGL line covers `webgl-viewer-*.js` and `renderer-*.js`, limit 30 kB gzip; `viewer-*.js` is in the
  route-chunk list.
- `gallery/entries/viewer.tsx`: nine states (pocket, pose, pose with stated bond orders, bond roles available, bond roles on,
  bond roles unavailable with the reason, loading, empty, no WebGL 2). Every cell with a canvas shows the software line in this browser, which is what it says.
- `src/features/molecule/MoleculePage.tsx`: the pose goes to the viewer as SDF; the chosen pose is in the address (`?pose=`); the
  bond-roles control is given the pose's `bond_roles` (one `?meta=1` request) or the server's reason.
- `src/features/doctor/` (`browserRow.ts`, its test, `DoctorPage.tsx`).
- `e2e/specs/viewer/viewer.spec.ts`.

## Measured on real hardware (2026-11-21)

`apps/web/scripts/gpu-check-windows.ps1` starts a headless **Google Chrome 157 on Windows** (a throw-away profile, deleted afterwards), drives it over the DevTools protocol on
localhost, loads the interface served from WSL2 (`node fake-api/server.mjs --port 8441`; WSL2's localhost is reachable from Windows), clicks `Check 3D in this browser` on the Doctor page,
opens the example protein (14,938 atoms) and orbits the camera with the keyboard for about 3.6 s. Nothing is sent anywhere and nothing is installed.

| Graphics | Renderer string (as the page read it) | Doctor row | Orbit, frames drawn | Software line |
|---|---|---|---|---|
| Intel integrated (Chrome's default pick on this laptop) | `ANGLE (Intel, Intel(R) Graphics (0x00007D67) Direct3D11 vs_5_0 ps_5_0, D3D11)` | **3.0 ms per frame** | 1,006 | not shown |
| NVIDIA GeForce RTX 5070 Laptop GPU (`-Discrete`, `--force-high-performance-gpu`) | `ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Laptop GPU (0x00002D58) Direct3D11 vs_5_0 ps_5_0, D3D11)` | **1.0 to 1.1 ms per frame** (three runs) | 1,008, 1,011, 995 | not shown |
| (for comparison) SwiftShader in headless Chromium 151 on Linux | `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) ...))` | about 254 ms per frame | | shown |

The view reached `data-gl="ready"` on both cards and rendered correctly (screenshot compared by eye). The viewer asks for `powerPreference: 'high-performance'`; headless Chrome ignored it and took the
integrated card, which is why the discrete card needs the flag in this check.

**Edge, and a headed desktop session (same day, same laptop, same script; `-Chrome <msedge.exe>`, and the new `-Headed` switch, which opens a real browser window for the few seconds the check takes):**

| Browser, mode | Card the page got | Doctor row | Orbit, frames drawn | Software line |
|---|---|---|---|---|
| Edge 158, headless | Intel integrated | **3.3 ms per frame** | 995 | not shown |
| Edge 158, headless, `-Discrete` | NVIDIA GeForce RTX 5070 Laptop GPU | **1.2 ms per frame** | 977 | not shown |
| Edge 158, headed | Intel integrated | **3.1 ms per frame** | 916 | not shown |
| Chrome 157, headed | Intel integrated | **4.1 ms per frame** | 977 | not shown |

The view reached `data-gl="ready"` in all four. **What this corrects:** the earlier note expected a headed browser to honour `powerPreference: 'high-performance'` on a hybrid laptop. On this machine it does
not: headed Edge and headed Chrome both took the Intel integrated card (Windows' per-app graphics setting, or `--force-high-performance-gpu`, decides which card a Windows browser uses, not the page).
At 3 to 4 ms per frame the integrated card is smooth, and the Doctor row names the card and the time, so the person is told what their browser is doing either way.

Not measured, and why: **Firefox** is not installed on this machine (and the check drives the browser over the Chrome DevTools protocol, which Firefox does not speak), **Safari** exists only on macOS, and there is
no other graphics card here; nor a scene larger than the example protein.

## After the merge with main (2026-11-21)

- **A protein riding on a pose** (a Boltz-2 or DynamicBind model comes with its own, induced-fit): `buildPose` takes the polymer residues of the pose's file out of the ligand and
  draws them as a thin dashed trace (`SLOT.INDUCED`, capsules only, so it adds no sphere and never moves the pose's bounds); the ligand's own atoms are what the pocket is chosen
  around (`PoseBuild.ligandXyz`). The legend gains `Predicted protein trace` (`data-induced-backbone`) and the text twin says the dashed trace is the model's protein, not the receptor
  file. Dashed because a shape says it without colour; thin because it must never be mistaken for the receptor's solid tube.
- **The docking box on the pose page** is drawn as an outline. With a molecule on show the pocket sticks are the residues near the molecule only (inside the box would bury it: 107
  residues in the example), and `Focus pocket` frames the molecule with its margin, not the box. With no molecule (the pocket step) the box is the pocket, as before.

## Contacts, the shared stage and the pocket map (23 December 2026)

- **A contact is drawn only where the files agree with the server.** `placeContacts` takes the receptor atom a pair names (chain, residue, atom name) and then the pose's atom: the one the server counts as its own (its index in the PDB form, which an SDF matches by order) where that atom has the element the server gives and a distance to the receptor's atom that is the server's number within 0.0065 Å (half a step of the server's two decimals, and the difference between the three decimals of the PDB form it reads and the four of the SDF drawn); else the atom of that element whose distance is the server's, the nearest to the server's count where two do equally well. An atom of a protein or a nucleic acid in the file is never the pose's (a file of the complex holds both). A pair that finds no such atom is not drawn, and says nothing: the table still lists it. A residue is named as the page names it: with no chain where the file gave none (`ResidueInfo.blankChain`; the reader lends such a residue the letter `A` for its own purposes), and the label says the pose's atom by the server's name for it (`ViewerContact.ligandAtom`), as the table does.
- **The lines are dashes on the layer of their pose** (`dashes`, cylinders of 0.035 Å, 0.055 Å for the residue in front), begun at the surface of each atom as it is drawn, so that they fade in and out with it and are drawn as ordinary geometry in both renderers (on the box's layer the WGSL shader inked them like the wire of the search box, alpha 0.3 between its corners, and the GLSL one did not). They are a part of their own (`contacts`) that picks nothing and casts no shadow in either renderer; the residue in front is drawn again with sticks 1.5 times as thick (`spot`, `buildPocket(…, 1.5)`).
- **The camera to a contact** (`contactView`): the contact is made square to the way the person looks by turning as little as that takes, then the view is turned about the line in steps of 20° (to 80° each way, and half a turn), and the side with the fewest atoms between the eye and the contact wins unless it costs more turning than an atom costs (0.8 per quarter turn). The distance is the contact's own, never nearer than it needs and never farther than the camera already is unless that is more than one and a half times the right one.
- **One stage for the molecule page.** `MoleculePage` renders `ViewerShell` once, through a portal into a host element it keeps (`features/molecule/StageSlot.tsx`), and each tab that shows the view gives that host a place. The canvas, the camera, the surface and the picks are the same ones in Pose and 3D and in Contacts, and while the next molecule's numbers load. With no tab to show it the host is out of the page and the stage draws nothing (it is not visible to its intersection observer).
- **The pocket map** (`features/molecule/pocketGeometry.ts`, `shared/chem/PocketDiagram2D.tsx`): the pose is laid on the view in which the fewest of its atoms lie on top of each other (every pair is judged by what is left of its distance in the picture, over a Fibonacci sphere of directions, the plane of its largest extent as the first guess and the tie-break), seen from the side away from the residues; every residue gets the direction in that plane of its nearest contact atom from the middle of the pose, and nodes are spread to a minimum angle without changing their order round the pose.
- **A software rasteriser gets a lighter picture in motion** (`Renderer.soft`, set from the renderer's own name: SwiftShader, llvmpipe and the like, `gl/info.ts`). Drawn on the CPU, the ribbon (24 sides, 8 steps to a residue, three passes) took about 20 times as long as the old tube (16 sides, 5 steps, two passes): 570 ms for a frame of the example protein at 1,280 × 720 against 28 ms, measured with `scripts/frametime.mjs` (output folder). On the real GPU the two cost the same (WebGL 2: p50 3.0 against 2.7 ms, p95 5.2 against 4.8 ms; WebGPU, the GPU's own clock: p50 5.3 against 5.1 ms, p95 6.4 against 6.9 ms; full screen at 1,440 × 900 @2, RTX 4090). So on software the ribbon's ring has 12 sides and the receptor is built with half the steps, the shadow map of the key light and the dark in the creases are left out of a frame in motion, and the camera cuts where it would fly (a flight at a few frames a second is none). The picture at rest and every saved image keep all of the light (the shadow, the dark in the creases, the smooth edge), on the coarser ribbon. Measured on the same machine at the same time, a frame in motion is then 100 to 140 ms where the old tube took 30 ms.

