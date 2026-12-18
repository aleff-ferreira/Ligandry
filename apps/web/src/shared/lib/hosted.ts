// Whether this build is the hosted workstation's (`VITE_LIGANDRY_HOSTED=1` when it is built). A constant of the build, not of the session: vite.config.ts writes the flag into
// the code as a literal, so the branches of a local build that name the approvals, the submissions or the operator's console are folded away and are not in it.
// Whether the person is signed in as an operator is asked of the server (`GET /api/hosted/session`), and only in a hosted build.
export const HOSTED: boolean = __HOSTED__;
