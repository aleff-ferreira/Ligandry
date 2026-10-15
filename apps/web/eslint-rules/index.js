// Ligandry's custom ESLint rules (UX_SPEC 10.4). Each rule has a failing fixture in test/lint-fixtures and a test in
// test/lint-rules.test.ts that proves it fires. Owner: W10.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const messagesDir = resolve(webRoot, 'messages');

const norm = (p) => p.split(sep).join('/');
const fileIs = (context, suffix) => norm(context.filename ?? context.getFilename()).endsWith(suffix);

// ---------------------------------------------------------------------------------------------------------------------
// no-magic-limits: a literal such as 57, 256 or 32 used as an engine limit, or any literal compared against a quantity
// the server owns (free bonds, atoms, box edges, spacing, scores). Limits come from the engine description (L2).
const SCIENCE = /(tors|torsion|free_?bonds?|rotatable|atoms?|atom_?types?|edge|spacing|grid|points|kcal|score|affinity|\bdg\b|delta_?g|\bki\b|exhaust|nrun|\bruns\b|evals|limit|threshold|residues?|vram|heavy)/i;
const COMPARISON = new Set(['<', '<=', '>', '>=', '==', '===', '!=', '!==']);
const noMagicLimits = {
  meta: {
    type: 'problem',
    docs: { description: 'No engine limit or scientific threshold as a literal in the page; render what the server returns (UX_SPEC L2).' },
    schema: [{ type: 'object', properties: { limits: { type: 'array', items: { type: 'number' } } }, additionalProperties: false }],
    messages: {
      limit: 'The literal {{value}} looks like an engine limit or scientific threshold. The page renders limits from the engine description (L2, UX_SPEC 10.4); never hard-code one.',
      compared: 'The literal {{value}} is compared against "{{name}}", a quantity the server owns. Thresholds come from the Plan or the engine description (L2).',
    },
  },
  create(context) {
    const limits = new Set((context.options[0] && context.options[0].limits) || [57, 256, 32]);
    const src = context.sourceCode ?? context.getSourceCode();
    const text = (n) => src.getText(n);
    const isNum = (n) => n && n.type === 'Literal' && typeof n.value === 'number';
    const isUnaryNum = (n) => n && n.type === 'UnaryExpression' && n.operator === '-' && isNum(n.argument);
    const numVal = (n) => (isNum(n) ? n.value : -n.argument.value);
    return {
      BinaryExpression(node) {
        if (!COMPARISON.has(node.operator)) return;
        for (const [lit, other] of [[node.left, node.right], [node.right, node.left]]) {
          if (!(isNum(lit) || isUnaryNum(lit))) continue;
          const v = numVal(lit);
          if (limits.has(v)) context.report({ node: lit, messageId: 'limit', data: { value: String(v) } });
          else if (Math.abs(v) >= 2 && SCIENCE.test(text(other))) context.report({ node: lit, messageId: 'compared', data: { value: String(v), name: text(other) } });
        }
      },
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && /(max|min|limit|cap|threshold)/i.test(node.id.name) && (isNum(node.init) || isUnaryNum(node.init)) && limits.has(numVal(node.init))) {
          context.report({ node: node.init, messageId: 'limit', data: { value: String(numVal(node.init)) } });
        }
      },
      Property(node) {
        const key = node.key.type === 'Identifier' ? node.key.name : node.key.type === 'Literal' ? String(node.key.value) : '';
        if (/^(max|min|limit|cap|threshold)/i.test(key) && (isNum(node.value) || isUnaryNum(node.value)) && limits.has(numVal(node.value))) {
          context.report({ node: node.value, messageId: 'limit', data: { value: String(numVal(node.value)) } });
        }
      },
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && callee.object.name === 'Math' && callee.property.type === 'Identifier' && ['min', 'max'].includes(callee.property.name)) {
          for (const arg of node.arguments) if (isNum(arg) && limits.has(arg.value)) context.report({ node: arg, messageId: 'limit', data: { value: String(arg.value) } });
        }
      },
    };
  },
};

// ---------------------------------------------------------------------------------------------------------------------
const noAlert = {
  meta: { type: 'problem', docs: { description: 'No alert(), confirm() or prompt() (UX_SPEC 1.5).' }, schema: [], messages: { alert: 'No modal alerts: {{name}}() is forbidden. Use a Dialog whose primary button names the consequence (2.9).' } },
  create(context) {
    const names = new Set(['alert', 'confirm', 'prompt']);
    return {
      CallExpression(node) {
        const c = node.callee;
        if (c.type === 'Identifier' && names.has(c.name)) context.report({ node, messageId: 'alert', data: { name: c.name } });
        if (c.type === 'MemberExpression' && c.object.type === 'Identifier' && ['window', 'globalThis'].includes(c.object.name) && c.property.type === 'Identifier' && names.has(c.property.name)) {
          context.report({ node, messageId: 'alert', data: { name: c.property.name } });
        }
      },
    };
  },
};

// ---------------------------------------------------------------------------------------------------------------------
const noRawToFixed = {
  meta: { type: 'problem', docs: { description: 'Number formatting lives in shared/lib/format.ts only (UX_SPEC 8.11).' }, schema: [], messages: { fmt: 'Number formatting ({{what}}) is allowed only in shared/lib/format.ts (8.11); use its formatters.' } },
  create(context) {
    if (fileIs(context, 'src/shared/lib/format.ts')) return {};
    return {
      CallExpression(node) {
        const c = node.callee;
        if (c.type === 'MemberExpression' && c.property.type === 'Identifier' && ['toFixed', 'toPrecision', 'toLocaleString'].includes(c.property.name)) {
          context.report({ node, messageId: 'fmt', data: { what: c.property.name + '()' } });
        }
      },
      MemberExpression(node) {
        if (node.object.type === 'Identifier' && node.object.name === 'Intl' && node.property.type === 'Identifier' && ['NumberFormat', 'RelativeTimeFormat', 'DateTimeFormat', 'PluralRules'].includes(node.property.name)) {
          if (!fileIs(context, 'src/shared/messages/index.ts')) context.report({ node, messageId: 'fmt', data: { what: 'Intl.' + node.property.name } });
        }
      },
    };
  },
};

// ---------------------------------------------------------------------------------------------------------------------
const noDirectEventSource = {
  meta: { type: 'problem', docs: { description: 'Only shared/api/sse.ts constructs EventSource (UX_SPEC 10.6).' }, schema: [], messages: { es: 'new EventSource is allowed only in shared/api/sse.ts: one stream per page scope with Last-Event-ID, epochs and the quiet fallback (10.6).' } },
  create(context) {
    if (fileIs(context, 'src/shared/api/sse.ts')) return {};
    return {
      NewExpression(node) {
        const c = node.callee;
        if ((c.type === 'Identifier' && c.name === 'EventSource') || (c.type === 'MemberExpression' && c.property.type === 'Identifier' && c.property.name === 'EventSource')) {
          context.report({ node, messageId: 'es' });
        }
      },
    };
  },
};

// ---------------------------------------------------------------------------------------------------------------------
const HEX = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-zA-Z_-])/;
const COLOR_FN = /\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\(/;
const noRawHex = {
  meta: { type: 'problem', docs: { description: 'No raw colours outside the generated token files (UX_SPEC 8.14).' }, schema: [], messages: { hex: 'Raw colour "{{value}}": components use the semantic tokens (var(--ink-1), Tailwind classes); raw values live only in tokens/tokens.json and the generated files.' } },
  create(context) {
    const f = norm(context.filename ?? context.getFilename());
    if (/\.gen\.ts$|src\/shared\/theme\/tokens\.ts$|\/tokens\//.test(f)) return {};
    const check = (node, value) => {
      if (typeof value !== 'string') return;
      const m = value.match(HEX) || value.match(COLOR_FN);
      if (m) context.report({ node, messageId: 'hex', data: { value: m[0] } });
    };
    return {
      Literal(node) { check(node, node.value); },
      TemplateElement(node) { check(node, node.value.cooked); },
    };
  },
};

// ---------------------------------------------------------------------------------------------------------------------
const figureRequiresProvenance = {
  meta: { type: 'problem', docs: { description: 'Every Figure names a provenance basis (UX_SPEC 8.12, L3).' }, schema: [], messages: { basis: '<Figure> must name its provenance basis (the `basis` prop, or a `provenance` object): every number opens (L3).' } },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'Figure') return;
        const ok = node.attributes.some((a) => a.type === 'JSXSpreadAttribute' || (a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier' && ['basis', 'provenance'].includes(a.name.name)));
        if (!ok) context.report({ node, messageId: 'basis' });
      },
    };
  },
};

// ---------------------------------------------------------------------------------------------------------------------
let catalogueCache = null;
function loadCatalogue() {
  const files = readdirSync(messagesDir).filter((f) => f.endsWith('.json'));
  const stamp = files.map((f) => statSync(join(messagesDir, f)).mtimeMs).join(',');
  if (catalogueCache && catalogueCache.stamp === stamp) return catalogueCache.ids;
  const ids = new Set();
  for (const f of files) for (const k of Object.keys(JSON.parse(readFileSync(join(messagesDir, f), 'utf8')))) ids.add(k);
  catalogueCache = { stamp, ids };
  return ids;
}
const copyIdExists = {
  meta: { type: 'problem', docs: { description: 'Every copy() id exists in the message catalogue (UX_SPEC 9.4).' }, schema: [], messages: { missing: 'Copy id "{{id}}" is not in messages/*.json. Every user-visible string comes from the catalogue (9.4).', literal: 'copy() takes a literal id so the catalogue contract can be checked; use copyCode(domain, code, field) for server codes.' } },
  create(context) {
    return {
      CallExpression(node) {
        const c = node.callee;
        if (!(c.type === 'Identifier' && c.name === 'copy')) return;
        const arg = node.arguments[0];
        if (!arg) return;
        if (arg.type === 'Literal' && typeof arg.value === 'string') {
          if (!loadCatalogue().has(arg.value)) context.report({ node: arg, messageId: 'missing', data: { id: arg.value } });
        } else if (arg.type === 'TemplateLiteral' && arg.expressions.length === 0) {
          const id = arg.quasis[0].value.cooked;
          if (!loadCatalogue().has(id)) context.report({ node: arg, messageId: 'missing', data: { id } });
        } else {
          context.report({ node: arg, messageId: 'literal' });
        }
      },
    };
  },
};

// ---------------------------------------------------------------------------------------------------------------------
const noRigidAssignment = {
  meta: { type: 'problem', docs: { description: "Only RigidAcknowledgement may set flexibility.mode = 'rigid' (UX_SPEC U3)." }, schema: [], messages: { rigid: "Only the RigidAcknowledgement component may set mode to 'rigid' (U3). Every other path keeps the molecules flexible." } },
  create(context) {
    if (fileIs(context, '/RigidAcknowledgement.tsx')) return {};
    const isRigid = (n) => (n.type === 'Literal' && n.value === 'rigid') || (n.type === 'TemplateLiteral' && n.expressions.length === 0 && n.quasis[0].value.cooked === 'rigid');
    return {
      Property(node) {
        const key = node.key.type === 'Identifier' ? node.key.name : node.key.type === 'Literal' ? node.key.value : '';
        if (key === 'mode' && isRigid(node.value)) context.report({ node, messageId: 'rigid' });
      },
      AssignmentExpression(node) {
        if (node.left.type === 'MemberExpression' && node.left.property.type === 'Identifier' && node.left.property.name === 'mode' && isRigid(node.right)) {
          context.report({ node, messageId: 'rigid' });
        }
      },
    };
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// The forbidden strings are assembled from parts so this file itself passes the static scan (HT02).
const FORBIDDEN = [['-', 'xr'].join(''), ['--', 'rigid'].join(''), 'Oops', 'Are you sure'];
const noForbiddenStrings = {
  meta: { type: 'problem', docs: { description: 'The converter flags of U4 and the forbidden copy of 1.3 appear nowhere.' }, schema: [], messages: { found: 'Forbidden string "{{what}}" (UX_SPEC U4, 1.3). No code path lowers a free-bond count with a converter flag; no "Oops" or "Are you sure" in copy.' } },
  create(context) {
    const src = context.sourceCode ?? context.getSourceCode();
    const check = (node, value) => {
      if (typeof value !== 'string') return;
      for (const w of FORBIDDEN) if (value.includes(w)) context.report({ node, messageId: 'found', data: { what: w } });
    };
    return {
      Program() {
        for (const c of src.getAllComments()) check(c, c.value);
      },
      Literal(node) { check(node, node.value); },
      TemplateElement(node) { check(node, node.value.cooked); },
      JSXText(node) { check(node, node.value); },
    };
  },
};

// ---------------------------------------------------------------------------------------------------------------------
const noInnerHtml = {
  meta: { type: 'problem', docs: { description: 'No innerHTML or dangerouslySetInnerHTML (UX_SPEC 9.3 CSP, XSS).' }, schema: [], messages: { html: '{{what}} is forbidden: render elements, never HTML strings.' } },
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name.type === 'JSXIdentifier' && node.name.name === 'dangerouslySetInnerHTML') context.report({ node, messageId: 'html', data: { what: 'dangerouslySetInnerHTML' } });
      },
      AssignmentExpression(node) {
        if (node.left.type === 'MemberExpression' && node.left.property.type === 'Identifier' && ['innerHTML', 'outerHTML'].includes(node.left.property.name)) {
          context.report({ node, messageId: 'html', data: { what: node.left.property.name } });
        }
      },
      CallExpression(node) {
        const c = node.callee;
        if (c.type === 'MemberExpression' && c.property.type === 'Identifier' && c.property.name === 'insertAdjacentHTML') context.report({ node, messageId: 'html', data: { what: 'insertAdjacentHTML' } });
      },
    };
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// no-deep-imports: shared/* and features/* are imported through their index only (UX_SPEC 10.3 rule 2).
const noDeepImports = {
  meta: { type: 'problem', docs: { description: 'shared/* and features/* expose their index.ts only; no deep imports (10.3 rule 2).' }, schema: [], messages: { deep: 'Deep import into "{{pkg}}": import the folder ("{{pkg}}") whose index.ts is its public surface (10.3 rule 2).' } },
  create(context) {
    const file = norm(resolve(context.filename ?? context.getFilename()));
    const srcRoot = norm(resolve(webRoot, 'src')) + '/';
    const owner = (abs) => {
      const rel = abs.startsWith(srcRoot) ? abs.slice(srcRoot.length) : null;
      if (!rel) return null;
      let m = rel.match(/^(shared\/[^/]+)(\/.*)?$/);
      if (m) return { pkg: m[1], rest: m[2] || '' };
      m = rel.match(/^(features\/screens-new\/[^/]+|features\/[^/]+)(\/.*)?$/);
      if (m) return { pkg: m[1], rest: m[2] || '' };
      return null;
    };
    return {
      ImportDeclaration(node) {
        const spec = node.source.value;
        if (typeof spec !== 'string' || !spec.startsWith('.')) return;
        const target = norm(resolve(dirname(file), spec));
        const t = owner(target);
        if (!t) return;
        const self = owner(file);
        if (self && self.pkg === t.pkg) return;
        if (t.rest === '' || t.rest === '/index' || t.rest === '/index.ts' || t.rest === '/index.tsx') return;
        context.report({ node: node.source, messageId: 'deep', data: { pkg: t.pkg } });
      },
    };
  },
};

export default {
  meta: { name: 'eslint-plugin-ligandry', version: '0.1.0' },
  rules: {
    'no-magic-limits': noMagicLimits,
    'no-alert': noAlert,
    'no-raw-tofixed': noRawToFixed,
    'no-direct-eventsource': noDirectEventSource,
    'no-raw-hex': noRawHex,
    'figure-requires-provenance': figureRequiresProvenance,
    'copy-id-exists': copyIdExists,
    'no-rigid-assignment': noRigidAssignment,
    'no-forbidden-strings': noForbiddenStrings,
    'no-inner-html': noInnerHtml,
    'no-deep-imports': noDeepImports,
  },
};
