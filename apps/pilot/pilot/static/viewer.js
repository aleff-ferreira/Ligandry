/* Orthographic pocket view. All structures use the PDB frame. The lines
   are the inferred connections from the server. They carry no bond order. */
(async () => {
  const figure = document.querySelector("[data-viewer]");
  if (!figure) return;
  const label = figure.querySelector(".view-label");
  const isEn = document.documentElement.lang === "en-GB";
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const svg = figure.querySelector("svg");
  const drawing = svg.querySelector(".drawing");
  const colors = {
    C: "#b4e5c8", O: "#fa968b", N: "#8bc2ff", S: "#f6cf72",
    P: "#ffc094", F: "#a3dd91", Cl: "#90d484", Br: "#d49b84", I: "#c99cdf",
  };
  function mark(name, attributes, parent) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
    if (parent) parent.append(el);
    return el;
  }
  // Neutral light and shade, retaining the element colour at the midtone.
  function stop(gradient, color, offset, light) {
    const channels = color.slice(1).match(/../g).map(hex => {
      const c = parseInt(hex, 16);
      return Math.round(c * (1 - Math.abs(light)) + Math.max(light, 0) * 255);
    });
    return mark("stop", { offset, "stop-color": "rgb(" + channels.join(",") + ")" }, gradient);
  }

  figure.setAttribute("aria-busy", "true");
  try {
    const response = await fetch(figure.dataset.reference, { credentials: "same-origin" });
    if (!response.ok) throw Error("reference");
    const ref = await response.json();
    const models = JSON.parse(document.getElementById("calculated-poses")?.textContent || "[]");
    const choices = document.querySelector("#pose");
    const defs = mark("defs", {}, svg);
    const scaleBar = mark("g", { class: "distance", transform: "translate(20 278)", "aria-hidden": "true" }, svg);
    const bar = mark("path", {}, scaleBar);
    const distance = mark("text", { x: 0, y: -8 }, scaleBar);
    let yaw = -0.8, pitch = 0.32, goal = yaw;
    let scale, radius, animation, drag, raf;
    const atoms = [], links = [], layers = [];

    // Rebuild only on a discrete change of pose. The receptor never morphs.
    function choose() {
      const selected = models[Number(choices?.value || 0)];
      const ligand = selected?.model || ref.reference;
      atoms.length = links.length = layers.length = 0;
      defs.replaceChildren();
      drawing.replaceChildren();
      const styles = new Map();
      radius = 7;
      for (const structure of [ref.protein, ligand]) {
        const front = structure === ligand;
        const kind = front ? "ligand" : "protein";
        const size = front ? 5.2 : 2.4;
        const width = front ? 3.2 : 1.5;
        const points = structure.atoms.map(([x, y, z, element]) => {
          x -= ref.center[0]; y -= ref.center[1]; z -= ref.center[2];
          radius = Math.max(radius, Math.hypot(x, y, z));
          const color = front ? colors[element] || "#d8d6c8" : "#78909b";
          if (!styles.has(color)) {
            const id = "bead-" + styles.size;
            const grad = mark("radialGradient", { id, cx: ".44", cy: ".39", r: ".64", fx: ".32", fy: ".23" }, defs);
            stop(grad, color, 0, .85);
            stop(grad, color, .15, .24);
            stop(grad, color, .38, 0);
            stop(grad, color, .80, -.43);
            stop(grad, color, .94, -.21);
            stop(grad, color, 1, -.43);
            styles.set(color, "url(#" + id + ") " + color);
          }
          const node = mark("circle", { class: kind, r: size, fill: styles.get(color),
            stroke: front ? "#18312d" : "#536b76", "stroke-width": front ? .65 : .35 });
          const atom = { x, y, z, front, node };
          atoms.push(atom);
          layers.push(atom);
          return atom;
        });
        const color = front ? "#c3d7c8" : "#536b76";
        for (const [i, j] of structure.bonds) {
          const id = "link-" + links.length;
          const grad = mark("linearGradient", { id, gradientUnits: "userSpaceOnUse" }, defs);
          stop(grad, color, 0, -.48);
          const glint = stop(grad, color, .5, front ? .48 : .25);
          stop(grad, color, 1, -.48);
          const node = mark("line", { class: kind, stroke: "url(#" + id + ") " + color, "stroke-width": width });
          const link = { a: points[i], b: points[j], front, node, size, width, grad, glint };
          links.push(link);
          layers.push(link);
        }
      }
      scale = 130 / radius;
      const units = scale >= 12 ? 2 : scale >= 5 ? 5 : 10;
      bar.setAttribute("d", "M0 -4 V0 h" + units * scale + " v-4");
      distance.textContent = units + " Å";
      label.textContent = selected
        ? selected.label + (isEn ? " · streptavidin" : " · estreptavidina")
        : isEn ? "Biotin · streptavidin" : "Biotina · estreptavidina";
      project();
    }

    function project() {
      const ca = Math.cos(yaw), sa = Math.sin(yaw);
      const cb = Math.cos(pitch), sb = Math.sin(pitch);
      for (const p of atoms) {
        const v = p.x * sa + p.z * ca;
        p.u = 240 + scale * (p.x * ca - p.z * sa);
        p.v = 150 - scale * (p.y * cb - v * sb);
        p.depth = p.y * sb + v * cb;
        p.node.setAttribute("cx", p.u);
        p.node.setAttribute("cy", p.v);
      }
      for (const link of links) {
        const { a, b, grad, glint, node, size, width } = link;
        const dx = b.u - a.u, dy = b.v - a.v;
        const length = Math.hypot(dx, dy);
        link.depth = (a.depth + b.depth) / 2;
        // Keep both centre coordinates. Confine the visible shaft to the
        // gap between the projected discs, including a foreshortened bond.
        const inset = Math.sqrt(size * size - .25 * width * width);
        node.setAttribute("x1", a.u);
        node.setAttribute("y1", a.v);
        node.setAttribute("x2", b.u);
        node.setAttribute("y2", b.v);
        node.setAttribute("stroke-dasharray", [0, inset, Math.max(0, length - 2 * inset), length].join(" "));
        const nx = -dy / (length || 1), ny = dx / (length || 1);
        const sx = nx * width / 2, sy = ny * width / 2;
        grad.setAttribute("x1", a.u - sx);
        grad.setAttribute("x2", a.u + sx);
        grad.setAttribute("y1", a.v - sy);
        grad.setAttribute("y2", a.v + sy);
        glint.setAttribute("offset", .5 - .28 * (.46 * nx + .74 * ny));
      }
      // A depth-sorted vector diagram. Nearby protein features may cross
      // the ligand. The workstation viewer handles per-pixel occlusion.
      layers.sort((a, b) => a.depth - b.depth);
      let next = drawing.firstChild;
      for (const shape of layers) {
        if (!shape.front) shape.node.setAttribute("opacity", .83 + .16 * shape.depth / radius);
        if (shape.node === next) next = next.nextSibling;
        else drawing.insertBefore(shape.node, next);
      }
    }

    function redraw() {
      if (!raf) raf = requestAnimationFrame(tick);
    }
    function tick(now) {
      raf = undefined;
      if (animation) {
        const t = reduced.matches ? 1 : Math.min(1, Math.max(0, (now - animation.start) / 210));
        yaw = goal + (animation.from - goal) * (1 - t) ** 3;
        if (t < 1) redraw();
        else animation = undefined;
      }
      project();
    }
    choose();
    figure.querySelector(".rotations").hidden = false;
    const note = figure.querySelector("[data-inference]");
    if (note) note.hidden = false;
    for (const button of figure.querySelectorAll("[data-turn]")) {
      button.addEventListener("click", () => {
        goal += Number(button.dataset.turn) * .32;
        animation = { from: yaw, start: performance.now() };
        redraw();
      });
    }
    if (choices) {
      choices.closest("[data-pose-select]").hidden = false;
      choices.addEventListener("change", choose);
    }
    svg.addEventListener("pointerdown", (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      animation = undefined;
      goal = yaw;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener("pointermove", (e) => {
      if (drag?.id !== e.pointerId) return;
      yaw += (e.clientX - drag.x) * .012;
      goal = yaw;
      pitch = Math.max(-1.5, Math.min(1.5, pitch + (e.clientY - drag.y) * .012));
      drag.x = e.clientX;
      drag.y = e.clientY;
      redraw();
    });
    svg.addEventListener("lostpointercapture", (e) => {
      if (drag?.id === e.pointerId) drag = undefined;
    });
  } catch {
    label.textContent = isEn ? "Could not load the visualisation." : "Não foi possível carregar a visualização.";
  } finally {
    figure.removeAttribute("aria-busy");
  }
})();
