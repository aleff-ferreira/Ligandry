/// <reference types="vite/client" />

/** True in dev and in the `gallery` build mode; false in the production bundle (UX_SPEC 2.3). */
declare const __GALLERY__: boolean;
/** True in the hosted workstation's build (`VITE_LIGANDRY_HOSTED=1`); false in every other (shared/lib/hosted.ts). */
declare const __HOSTED__: boolean;
/** package.json version, for About (7.4). */
declare const __APP_VERSION__: string;

/** The catalogue of a lazy domain without its section-only words (vite/message-domains.ts). Where the plugin is absent the file loads whole. */
declare module '*.json?whole' {
  const entries: Record<string, unknown>;
  export default entries;
}
