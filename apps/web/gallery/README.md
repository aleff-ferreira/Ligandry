# `/__gallery`

Every component of UX_SPEC 8.13 with **all** its states, in both themes and both densities (owner W2). These cells are
the visual-regression baseline of 13.5: `e2e/specs/visual/gallery.spec.ts` screenshots one cell per
component x state x theme x density.

- `npm run dev` then open <http://127.0.0.1:5173/__gallery>.
- One cell: `/__gallery?entry=Figure&state=zero&theme=light&density=compact`; add `&motion=reduce` for the
  reduced-motion twin (8.8).
- Every cell carries `data-gallery-cell="<entry>/<state>"`, so a spec never depends on the layout.
- The gallery is not in the production bundle: `vite build --mode production` has one input (`index.html`), and
  `/__gallery` is rewritten to `gallery/index.html` only by the dev server and the `gallery` build mode
  (`vite.config.ts`).

Components that cannot stand alone without the router or the API (`Rail`, `TopBar`, `StatusStrip`, `CommandPalette`,
`NoticesBell`) are covered by the page matrix of 13.5 instead; `apps/web/INTEGRATION_NOTES.md` lists them.
Adding a component: add an entry to `gallery/entries/*.tsx` (id, group, owner, one-line note, every state). A component
without a gallery entry is not done (10.3 rule 7).
