// An HTTP response as gh prints it (`gh api -i`) or caches it: the status line, the headers, a blank
// line, the body. Its own module so gh-budget.mjs can read one without loading gh-calls.mjs, which loads
// gh-budget.mjs from inside its own top-level await.

// -> { status, head, body }, status null where there is no status line.
export function splitHttp(out) {
  const s = String(out ?? ''), cut = /\r?\n\r?\n/.exec(s);
  const head = cut ? s.slice(0, cut.index) : s, body = cut ? s.slice(cut.index + cut[0].length) : '';
  return { status: Number(/^HTTP\/[\d.]+ (\d{3})/.exec(head)?.[1]) || null, head, body };
}
// The value of header `name` in splitHttp's head, any case, trimmed. -> the value, or null.
export const httpHeader = (head, name) => new RegExp(`^${name}:[ \\t]*(.+?)[ \\t]*$`, 'im').exec(head)?.[1] ?? null;
