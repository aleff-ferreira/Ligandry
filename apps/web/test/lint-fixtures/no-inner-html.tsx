// FAILS ligandry/no-inner-html: render elements, never HTML strings (UX_SPEC 9.3).
export function Unsafe({ html }: { html: string }) {
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}
