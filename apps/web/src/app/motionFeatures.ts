// The animation features that `LazyMotion` loads (providers.tsx), in a module of their own so that the first paint does not
// carry them (UX_SPEC 9.2: the shell budget).
import { domAnimation } from 'motion/react';

export default domAnimation;
