/* An orthographic projection of the reference pocket and the selected ligand, both in the PDB frame. */
(async () => {
  const figure = document.querySelector("[data-viewer]");
  if (!figure) return;
  const label = figure.querySelector(".view-label");
  const isEn = document.documentElement.lang === "en-GB";
  try {
    const response = await fetch(figure.dataset.reference, {
      credentials: "same-origin",
    });
    if (!response.ok) throw new Error("reference");
    const ref = await response.json();
    const models = JSON.parse(
      document.getElementById("calculated-poses")?.textContent || "[]",
    );
    const choices = document.querySelector("#pose");
    const svg = figure.querySelector("svg");
    const drawing = svg.querySelector(".drawing");
    const colors = {
      C: "#b4e5c8",
      O: "#fa968b",
      N: "#8bc2ff",
      S: "#f6cf72",
      P: "#ffc094",
      F: "#a3dd91",
      Cl: "#90d484",
      Br: "#d49b84",
      I: "#c99cdf",
    };
    let yaw = -0.8,
      pitch = 0.32;
    function mark(name, attributes) {
      const el = document.createElementNS("http://www.w3.org/2000/svg", name);
      for (const [key, value] of Object.entries(attributes))
        el.setAttribute(key, value);
      return el;
    }
    function render() {
      const selection = models[Number(choices?.value || 0)];
      const ligand = selection?.model || ref.reference;
      const layers = [
        [ref.protein, false],
        [ligand, true],
      ];
      const radius = Math.max(
        7,
        ...layers.flatMap(([s]) =>
          s.atoms.map(([x, y, z]) =>
            Math.hypot(x - ref.center[0], y - ref.center[1], z - ref.center[2]),
          ),
        ),
      );
      const scale = 130 / radius;
      const nodes = [];
      for (const [structure, front] of layers) {
        const points = structure.atoms.map(([x, y, z, element]) => {
          x -= ref.center[0];
          y -= ref.center[1];
          z -= ref.center[2];
          const u = x * Math.cos(yaw) - z * Math.sin(yaw);
          const v = x * Math.sin(yaw) + z * Math.cos(yaw);
          return {
            x: 240 + scale * u,
            y: 150 - scale * (y * Math.cos(pitch) - v * Math.sin(pitch)),
            depth: y * Math.sin(pitch) + v * Math.cos(pitch),
            element,
          };
        });
        for (const [i, j] of structure.bonds) {
          const a = points[i],
            b = points[j];
          nodes.push([
            front,
            (a.depth + b.depth) / 2,
            mark("line", {
              x1: a.x,
              y1: a.y,
              x2: b.x,
              y2: b.y,
              stroke: front ? "#c3d7c8" : "#536b76",
              "stroke-width": front ? 3.2 : 1.5,
              "stroke-linecap": "round",
            }),
          ]);
        }
        for (const p of points)
          nodes.push([
            front,
            p.depth + 0.03,
            mark("circle", {
              cx: p.x,
              cy: p.y,
              r: front ? 5.2 : 2.4,
              fill: front ? colors[p.element] || "#d8d6c8" : "#78909b",
              stroke: front ? "#18312d" : "none",
              "stroke-width": 1.1,
            }),
          ]);
      }
      nodes.sort((a, b) => Number(a[0]) - Number(b[0]) || a[1] - b[1]);
      drawing.replaceChildren(...nodes.map(([, , node]) => node));
      label.textContent = selection
        ? selection.label + (isEn ? " · streptavidin" : " · estreptavidina")
        : isEn
          ? "Biotin · streptavidin"
          : "Biotina · estreptavidina";
    }
    render();
    figure.querySelector(".rotations").hidden = false;
    for (const button of figure.querySelectorAll("[data-turn]"))
      button.addEventListener("click", () => {
        yaw += Number(button.dataset.turn) * 0.32;
        render();
      });
    if (choices) {
      choices.closest("[data-pose-select]").hidden = false;
      choices.addEventListener("change", render);
    }
    let drag;
    svg.addEventListener("pointerdown", (e) => {
      drag = [e.clientX, e.clientY];
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener("pointermove", (e) => {
      if (!drag) return;
      yaw += (e.clientX - drag[0]) * 0.012;
      pitch = Math.max(
        -1.5,
        Math.min(1.5, pitch + (e.clientY - drag[1]) * 0.012),
      );
      drag = [e.clientX, e.clientY];
      render();
    });
    svg.addEventListener("lostpointercapture", () => {
      drag = null;
    });
  } catch {
    label.textContent = isEn
      ? "Could not load the visualisation."
      : "Não foi possível carregar a visualização.";
  }
})();
