// The two numbers the viewer's words quote, kept in one place the shell and the scene both read (UX_SPEC 6.5 and 4.2).

/** Residues within this distance (angstroms) of a ligand atom are part of its pocket and drawn as sticks. */
export const POCKET_CUTOFF = 4.5;
/** At most this many residues are drawn as sticks; beyond it the nearest are kept and the page says so. */
export const STICK_RESIDUES = 400;
/** The most poses (or models of an ensemble) the stage draws together: each takes a layer of its own. */
export const POSE_LAYERS = 7;
