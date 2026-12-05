// The flags of a result (UX_SPEC 6.2, 6.4): their words, the NA-TZ capture and its explanation, and the tag that shows one. The Results table and the molecule
// page share it; it is a module of its own because it carries the words of the `engines` and `results` domains, which the shell must not.
export { FlagTag, type FlagTagProps } from './FlagTag';
export { NA_TZ_CAPTURE_FLAG, NaTzCaptureFlag, naTzNotice, naTzOfEngines, type NaTzStat } from './NaTzFlag';
export { flagLabel } from './flagLabel';
