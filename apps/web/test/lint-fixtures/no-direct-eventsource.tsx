// FAILS ligandry/no-direct-eventsource: only shared/api/sse.ts constructs EventSource (UX_SPEC 10.6).
export function listen(url: string) {
  return new EventSource(url);
}
