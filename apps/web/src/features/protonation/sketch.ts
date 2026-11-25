import release from '../../../sketcher-release.json';

export const editorVersion = release.version;
export const editorUrl = '/vendor/ketcher/' + editorVersion + '/index.html?disableMacromoleculesEditor=true';

export type Tool = 'single' | 'double' | 'triple' | 'C' | 'N' | 'O' | 'S' | 'positive' | 'negative' | 'erase';
type Graph = {
  atoms: Map<number, { charge: number }>;
  bonds: { size: number };
  findConnectedComponents(all: boolean): { size: number }[];
};
export type Ketcher = {
  getMolfile(format: 'v3000'): Promise<string>;
  getSmiles(): Promise<string>;
  setMolecule(structure: string): Promise<void>;
  containsReaction(): boolean;
  editor: {
    struct(): Graph;
    tool(name: string, options?: object | number): unknown;
    subscribe(type: 'change', callback: () => void): unknown;
    unsubscribe(type: 'change', subscription: unknown): void;
    historySize(): { undo: number; redo: number };
    undo(): void;
    redo(): void;
    centerViewportAccordingToStruct(): void;
    zoom(value?: number): number;
  };
};
export type Drawing = {
  atoms: number; bonds: number; charge: number; fragments: number; mol: string; smiles: string;
};
export const emptyDrawing: Drawing = { atoms: 0, bonds: 0, charge: 0, fragments: 0, mol: '', smiles: '' };

/** Fit visible ink after Ketcher has painted its coordinate-based camera change. */
export function fitDrawing(api: Ketcher, frame: HTMLIFrameElement | null) {
  const ed = api.editor;
  const svg = frame?.contentDocument?.querySelector<SVGSVGElement>('svg[data-testid="canvas"]');
  const viewport = svg?.getBoundingClientRect();
  if (!svg || !viewport?.width || !viewport.height) return ed.zoom();
  const shapes = Array.from(svg.querySelectorAll('text, [data-testid="bond"]'),
    (node) => node.getBoundingClientRect()).filter((box) => box.width || box.height);
  if (!shapes.length) return ed.zoom();
  const width = Math.max(...shapes.map((box) => box.right)) - Math.min(...shapes.map((box) => box.left));
  const height = Math.max(...shapes.map((box) => box.bottom)) - Math.min(...shapes.map((box) => box.top));
  const margin = 36;
  const scale = Math.min(1, (viewport.width - margin) / Math.max(1, width), (viewport.height - margin) / Math.max(1, height));
  if (scale < 1) {
    // zoom() preserves the center. Ketcher's centering command can independently reset the scale.
    ed.zoom(Math.max(0.1, ed.zoom() * scale));
  }
  return ed.zoom();
}

export function chooseTool(api: Ketcher, tool: Tool) {
  switch (tool) {
    case 'single': case 'double': case 'triple':
      api.editor.tool('bond', { type: { single: 1, double: 2, triple: 3 }[tool], stereo: 0 });
      break;
    case 'positive': case 'negative':
      api.editor.tool('charge', tool === 'positive' ? 1 : -1);
      break;
    case 'erase':
      api.editor.tool('eraser', 1);
      break;
    default:
      api.editor.tool('atom', { label: tool });
  }
}

export async function readDrawing(api: Ketcher): Promise<Drawing> {
  const graph = api.editor.struct();
  if (api.containsReaction()) throw new Error('reaction');
  if (!graph.atoms.size) return emptyDrawing;
  const atoms = graph.atoms.size;
  const bonds = graph.bonds.size;
  const fragments = graph.findConnectedComponents(true).length;
  const charge = Array.from(graph.atoms.values()).reduce((sum, atom) => sum + atom.charge, 0);
  // The model receives the actual connection table with stereo, isotopes and formal charges.
  // SMILES is an optional readable preview and can fail on a drawing still being edited.
  const mol = await api.getMolfile('v3000');
  if (!mol.includes('M  END')) throw new Error('export');
  const preview = (await api.getSmiles().catch(() => '')).trim();
  const smiles = /\s/.test(preview) ? '' : preview;
  return { atoms, bonds, charge, fragments, mol, smiles };
}

/** Ignore exports that finish after a newer edit, a cleared drawing, or unmount. */
export function observeDrawing(api: Ketcher, pending: () => void, publish: (drawing: Drawing) => void, fail: (error: unknown) => void) {
  let revision = 0;
  let active = true;
  let reading = false;
  async function drain() {
    if (reading) return;
    reading = true;
    try {
      while (active) {
        const current = revision;
        try {
          const drawing = await readDrawing(api);
          if (active && current === revision) publish(drawing);
        } catch (error) {
          if (active && current === revision) fail(error);
        }
        if (current === revision) break;
      }
    } finally {
      reading = false;
    }
  }
  const refresh = () => {
    ++revision;
    pending();
    // Indigo may notify listeners during an edit. Read the graph after the edit has finished.
    queueMicrotask(drain);
  };
  const subscription = api.editor.subscribe('change', refresh);
  return { refresh, stop() {
    active = false;
    api.editor.unsubscribe('change', subscription);
  } };
}
