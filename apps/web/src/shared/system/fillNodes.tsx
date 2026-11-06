// A catalogue sentence whose placeholders are components: `{download} to download` with the first one a Measure that
// opens its provenance. The sentence stays in the catalogue (9.4); only the slots are React nodes.
import { Fragment, type ReactNode } from 'react';

export function fillNodes(template: string, values: Record<string, ReactNode>): ReactNode {
  const parts = template.split(/(\{\w+\})/g);
  return parts.map((part, i) => {
    const m = part.match(/^\{(\w+)\}$/);
    if (!m) return <Fragment key={i}>{part}</Fragment>;
    const value = values[m[1] ?? ''];
    return <Fragment key={i}>{value ?? part}</Fragment>;
  });
}
