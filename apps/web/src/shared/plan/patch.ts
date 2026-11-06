// JSON merge patch (RFC 7396), the three-operation JSON Patch (RFC 6902) subset that a Plan's fixes carry, and the leaf
// diff that the draft conflict dialog prints. Pure functions: no React, no network, no scientific rule (L2, L11).

export type Plain = Record<string, unknown>;

export const isPlain = (value: unknown): value is Plain => typeof value === 'object' && value !== null && !Array.isArray(value);

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  if (isPlain(a) && isPlain(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) if (!deepEqual(a[key], b[key])) return false;
    return true;
  }
  return false;
}

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** Applies a merge patch to a document. `null` deletes a key, objects merge, arrays and scalars replace. Pure. */
export function applyMergePatch<T>(doc: T, patch: unknown): T {
  if (!isPlain(patch)) return clone(patch) as T;
  const base: Plain = isPlain(doc) ? { ...doc } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete base[key];
    else if (isPlain(value)) base[key] = applyMergePatch(base[key], value);
    else base[key] = clone(value);
  }
  return base as T;
}

/** Composes two merge patches into one that has the effect of both in order. Unlike applying, a `null` is kept: it still has to delete on the server. */
export function composePatches(first: Plain, second: Plain): Plain {
  const out: Plain = { ...first };
  for (const [key, value] of Object.entries(second)) {
    const before = out[key];
    out[key] = isPlain(value) && isPlain(before) ? composePatches(before, value) : clone(value);
  }
  return out;
}

export const isEmptyPatch = (patch: Plain): boolean => Object.keys(patch).length === 0;

// ---- JSON Patch (RFC 6902): add, remove, replace --------------------------------------------------------------------------------

export interface PatchOp {
  op: 'add' | 'remove' | 'replace';
  path: string;
  value?: unknown;
}

const unescapePointer = (segment: string): string => segment.replace(/~1/g, '/').replace(/~0/g, '~');

function pointer(path: string): string[] {
  if (path === '' || path === '/') return [];
  return path.replace(/^\//, '').split('/').map(unescapePointer);
}

/** Applies add, remove and replace to a copy of the document. An operation whose path does not exist is skipped, never guessed. */
export function applyJsonPatch<T>(doc: T, ops: readonly PatchOp[]): T {
  const root = clone(doc) as unknown;
  for (const op of ops) {
    const parts = pointer(op.path);
    const last = parts.pop();
    if (last === undefined) continue;
    let parent: unknown = root;
    for (const part of parts) {
      parent = Array.isArray(parent) ? parent[Number(part)] : isPlain(parent) ? parent[part] : undefined;
    }
    if (Array.isArray(parent)) {
      const index = last === '-' ? parent.length : Number(last);
      if (!Number.isInteger(index)) continue;
      if (op.op === 'add') parent.splice(index, 0, clone(op.value));
      else if (op.op === 'replace' && index < parent.length) parent[index] = clone(op.value);
      else if (op.op === 'remove' && index < parent.length) parent.splice(index, 1);
    } else if (isPlain(parent)) {
      if (op.op === 'remove') delete parent[last];
      else parent[last] = clone(op.value);
    }
  }
  return root as T;
}

/**
 * A JSON Patch against the draft as a merge patch: the whole top-level key of every document part an operation touched,
 * because a merge patch cannot address one element of an array. `null` when the operation removed the key.
 */
export function jsonPatchAsChange(doc: unknown, ops: readonly PatchOp[]): Plain {
  const next = applyJsonPatch(doc, ops) as Plain;
  const change: Plain = {};
  for (const op of ops) {
    const top = pointer(op.path)[0];
    if (top === undefined) continue;
    change[top] = top in next ? clone(next[top]) : null;
  }
  return change;
}

// ---- diff ------------------------------------------------------------------------------------------------------------------------

export interface LeafChange {
  path: string;
  before: unknown;
  after: unknown;
}

/** The leaves that differ between two documents, by dotted path. Arrays are compared whole (an engine list changes as one). */
export function diffLeaves(before: unknown, after: unknown, prefix = ''): LeafChange[] {
  if (isPlain(before) && isPlain(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return keys.flatMap((key) => diffLeaves(before[key], after[key], prefix ? `${prefix}.${key}` : key));
  }
  return deepEqual(before, after) ? [] : [{ path: prefix, before, after }];
}
