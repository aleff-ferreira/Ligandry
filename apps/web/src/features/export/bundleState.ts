// What the Export page makes of an export document (UX_SPEC 6.10, API_CONTRACT 8.15). The server's states of an export are building, ready and failed (a cancelled
// export ends failed, with its sentence in `error`); the job behind it is queued, running, finished, failed or cancelled (1.5). The page asks again only while
// the export is being made: at any other state, a known one or not, it stops, because an export that is not coming has nothing more to say, and a failure or a
// cancellation is never shown without the server's words (N005).
import { copy } from '../../shared/messages';

/** How often the page reads an export that is being made. */
export const BUILD_POLL_MS = 1500;

/** The fields of an export document (`GET /api/exports/{id}`) this module reads. */
export interface ExportDocLike {
  status?: string | null;
  ready?: boolean | null;
  error?: string | null;
  job?: { status?: string | null; error?: { title?: string | null; cause?: string | null } | null } | null;
}

export type BundleState = 'building' | 'ready' | 'failed' | 'unknown';

export interface BundleView {
  state: BundleState;
  /** The status as the server wrote it, for a state this page does not know. */
  status: string;
  /** The export was stopped on purpose: failed, but not broken. */
  cancelled: boolean;
  /** What the server said about a failure or a cancellation (else the page's own sentence for a cancellation). */
  words: string | null;
  /** The interval to read the export again at, or false when nothing more will change. */
  pollMs: number | false;
}

const READY = new Set(['ready', 'finished', 'done']);
const FAILED = new Set(['failed', 'error']);
const CANCELLED = new Set(['cancelled', 'canceled']);
const BUILDING = new Set(['', 'building', 'queued', 'running', 'pending']);

const sentence = (value: string | null | undefined): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

export function bundleState(doc: ExportDocLike | null | undefined): BundleView {
  const status = doc?.status ?? '';
  const jobStatus = doc?.job?.status ?? '';
  const view = (state: BundleState, cancelled = false, words: string | null = null): BundleView => ({
    state,
    status,
    cancelled,
    words,
    pollMs: state === 'building' ? BUILD_POLL_MS : false,
  });
  if (doc?.ready === true || READY.has(status)) return view('ready');
  const cancelled = CANCELLED.has(status) || CANCELLED.has(jobStatus);
  if (cancelled || FAILED.has(status) || FAILED.has(jobStatus)) {
    const words = sentence(doc?.error) ?? sentence(doc?.job?.error?.title) ?? sentence(doc?.job?.error?.cause);
    return view('failed', cancelled, words ?? (cancelled ? copy('results.export.cancelled_words') : null));
  }
  return view(BUILDING.has(status) ? 'building' : 'unknown');
}
