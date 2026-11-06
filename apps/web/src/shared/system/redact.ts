// Redaction for what the log drawer and the support report show (UX_SPEC 3.6 Install, AC-SETUP.INSTALL-05). The server
// redacts the log it serves and writes; this is the second line, so a token that slipped into one line still never
// reaches the screen, the clipboard or a saved file.
const PATTERNS: [RegExp, string][] = [
  // user:password@host in any URL, proxy settings included
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@'],
  // a one-time setup token in the URL fragment
  [/(#t=)[0-9a-f]{16,}/gi, '$1[redacted]'],
  // Authorization headers and bearer tokens
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 [redacted]'],
  // key=value or key: value pairs that name a secret
  [/\b((?:api[_-]?key|access[_-]?token|auth[_-]?token|token|password|passwd|secret|authorization)\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&]+)/gi, '$1[redacted]'],
  // GitHub and similar prefixed tokens
  [/\b(?:gh[pousr]_|github_pat_|glpat-|hf_)[A-Za-z0-9_]{16,}/g, '[redacted]'],
];

export const REDACTED = '[redacted]';

export function redactLine(line: string): string {
  let out = line;
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

export function redactLines(lines: readonly string[]): string[] {
  return lines.map(redactLine);
}

/** `/home/name/...` and `/root/...` become `~/...`, so a report never carries the user name (3.10.2). */
export function homeToTilde(text: string): string {
  return text.replace(/\/home\/[^/\s]+/g, '~').replace(/\/Users\/[^/\s]+/g, '~').replace(/\/root(?=\/|\s|$)/g, '~');
}
