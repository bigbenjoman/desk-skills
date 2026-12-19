// The one way a screenshot script reaches a preview or staging deployment behind Vercel's deployment
// protection (DS-1755). The script imports this and calls it once per browser context, before its
// first navigation:
//
//   const { bypassPreview } = await import(`${process.env.HOME}/.claude/desk/bin/preview-bypass.mjs`);
//   const { cookie } = await bypassPreview(context, 'https://my-app-git-fix-x.vercel.app/path');
//
// It reads the token from the file §4 Staging bypass token location names (`desk-env get
// staging-bypass`), in this process, so the worker never reads it, prints it or puts it on a command
// line, where its permission rules refuse it. Vercel takes the token once, on a navigation of a
// throwaway page, and sets its bypass cookie on the context: never as `extraHTTPHeaders`, which go on
// every cross-origin request too and break a third-party script's CORS preflight
// (desk-dev's desk-dev-staging-headless.md). The token is taken out of any error this throws.
//
// -> { origin, cookie }: `cookie` is whether the context now holds Vercel's `_vercel_jwt` cookie for
// that origin. false means the deployment is not protected, or refused the token: the page then loads
// Vercel's login, which the script should treat as a failed capture, not a screenshot.
import {
  configValue,
  expandHome,
  isNone,
} from './desk-env.mjs';
import { readFileSync } from 'node:fs';

export const BYPASS_COOKIE = '_vercel_jwt';

// The token file's path: `tokenFile`, else the config row. Throws naming the row when it is unset.
export function bypassTokenFile(tokenFile) {
  const raw = tokenFile ?? configValue('staging-bypass');
  if (!raw || isNone(raw)) {
    throw new Error('preview-bypass: §4 Staging bypass token location (desk-env get staging-bypass) is unset, so a protected preview cannot be reached: run /desk-setup');
  }
  return expandHome(raw);
}

function readToken(file) {
  let token;
  try { token = readFileSync(file, 'utf8').trim(); } catch (e) { throw new Error(`preview-bypass: cannot read the bypass token file ${file} (${e.code ?? e.message})`); }
  if (!token) throw new Error(`preview-bypass: the bypass token file ${file} is empty`);
  return token;
}

// `text` with every spelling of `token` (as written and URL-encoded) replaced.
export const redact = (text, token) => [token, encodeURIComponent(token)]
  .reduce((s, t) => s.split(t).join('<bypass token>'), String(text ?? ''));

export async function bypassPreview(context, url, { tokenFile } = {}) {
  const origin = new URL(url).origin;
  const token = readToken(bypassTokenFile(tokenFile));
  const target = `${origin}/?x-vercel-protection-bypass=${encodeURIComponent(token)}&x-vercel-set-bypass-cookie=true`;
  const page = await context.newPage();
  try {
    await page.goto(target, { waitUntil: 'domcontentloaded' });
  } catch (e) {
    throw new Error(`preview-bypass: opening ${origin} failed: ${redact(e?.message ?? e, token)}`);
  } finally {
    await page.close().catch(() => {});
  }
  const cookies = await context.cookies(origin);
  return { origin, cookie: cookies.some((c) => c.name === BYPASS_COOKIE) };
}
