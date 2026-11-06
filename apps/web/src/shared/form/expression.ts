// The tiny expression language of `x-ligandry.visible_if` (UX_SPEC 10.7): `heuristics == false`, `flexdist_ligand != null`,
// `mode != 'hts'`, a bare field name for "is set". It exists so a field can appear or disappear as another changes; whether
// a configuration is valid is the server's alone (L11). An expression this evaluator cannot read shows the field, never hides it.
type Value = unknown;

type Node =
  | { t: 'lit'; v: Value }
  | { t: 'id'; name: string }
  | { t: 'not'; a: Node }
  | { t: 'and'; a: Node; b: Node }
  | { t: 'or'; a: Node; b: Node }
  | { t: 'cmp'; op: '==' | '!=' | '<' | '<=' | '>' | '>='; a: Node; b: Node };

interface Token {
  k: 'num' | 'str' | 'id' | 'op' | 'end';
  v: string;
}

function tokenize(source: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source.charAt(i);
    if (/\s/.test(c)) {
      i += 1;
    } else if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(source.charAt(i + 1)))) {
      let j = i + 1;
      while (j < source.length && /[0-9.]/.test(source.charAt(j))) j += 1;
      out.push({ k: 'num', v: source.slice(i, j) });
      i = j;
    } else if (c === "'" || c === '"') {
      const end = source.indexOf(c, i + 1);
      if (end < 0) throw new Error('unterminated string');
      out.push({ k: 'str', v: source.slice(i + 1, end) });
      i = end + 1;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < source.length && /[A-Za-z0-9_.]/.test(source.charAt(j))) j += 1;
      out.push({ k: 'id', v: source.slice(i, j) });
      i = j;
    } else {
      const two = source.slice(i, i + 2);
      if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) {
        out.push({ k: 'op', v: two });
        i += 2;
      } else if (['<', '>', '!', '(', ')'].includes(c)) {
        out.push({ k: 'op', v: c });
        i += 1;
      } else throw new Error(`unexpected ${c}`);
    }
  }
  out.push({ k: 'end', v: '' });
  return out;
}

function parse(source: string): Node {
  const tokens = tokenize(source);
  let pos = 0;
  const peek = () => tokens[pos] ?? { k: 'end' as const, v: '' };
  const eat = (v?: string) => {
    const t = peek();
    if (v !== undefined && t.v !== v) throw new Error(`expected ${v}`);
    pos += 1;
    return t;
  };
  const primary = (): Node => {
    const t = peek();
    if (t.k === 'op' && t.v === '(') {
      eat('(');
      const inner = or();
      eat(')');
      return inner;
    }
    if (t.k === 'num') {
      eat();
      return { t: 'lit', v: Number(t.v) };
    }
    if (t.k === 'str') {
      eat();
      return { t: 'lit', v: t.v };
    }
    if (t.k === 'id') {
      eat();
      if (t.v === 'true') return { t: 'lit', v: true };
      if (t.v === 'false') return { t: 'lit', v: false };
      if (t.v === 'null') return { t: 'lit', v: null };
      return { t: 'id', name: t.v };
    }
    throw new Error('unexpected token');
  };
  const cmp = (): Node => {
    const a = primary();
    const t = peek();
    if (t.k === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(t.v)) {
      eat();
      return { t: 'cmp', op: t.v as '==' | '!=' | '<' | '<=' | '>' | '>=', a, b: primary() };
    }
    return a;
  };
  const unary = (): Node => {
    if (peek().k === 'op' && peek().v === '!') {
      eat('!');
      return { t: 'not', a: unary() };
    }
    return cmp();
  };
  const and = (): Node => {
    let a = unary();
    while (peek().k === 'op' && peek().v === '&&') {
      eat();
      a = { t: 'and', a, b: unary() };
    }
    return a;
  };
  const or = (): Node => {
    let a = and();
    while (peek().k === 'op' && peek().v === '||') {
      eat();
      a = { t: 'or', a, b: and() };
    }
    return a;
  };
  const node = or();
  if (peek().k !== 'end') throw new Error('trailing input');
  return node;
}

/** Undefined and null are the same thing to an expression: a field that has no value. */
const norm = (v: Value): Value => (v === undefined ? null : v);

function run(node: Node, values: Record<string, Value>): Value {
  switch (node.t) {
    case 'lit':
      return node.v;
    case 'id':
      return norm(values[node.name]);
    case 'not':
      return !run(node.a, values);
    case 'and':
      return Boolean(run(node.a, values)) && Boolean(run(node.b, values));
    case 'or':
      return Boolean(run(node.a, values)) || Boolean(run(node.b, values));
    case 'cmp': {
      const a = run(node.a, values);
      const b = run(node.b, values);
      switch (node.op) {
        case '==':
          return a === b;
        case '!=':
          return a !== b;
        default: {
          if (typeof a !== 'number' || typeof b !== 'number') return false;
          return node.op === '<' ? a < b : node.op === '<=' ? a <= b : node.op === '>' ? a > b : a >= b;
        }
      }
    }
  }
}

/** Evaluates an expression against the current values; `fallback` when it cannot be read. */
export function evaluate(expression: string | null | undefined, values: Record<string, Value>, fallback = true): boolean {
  if (!expression || expression.trim() === '') return fallback;
  try {
    return Boolean(run(parse(expression), values));
  } catch {
    return fallback;
  }
}
