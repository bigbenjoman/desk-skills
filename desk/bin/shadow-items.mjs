// The repo's shadow reviews on file (shadow-review.mjs, which describes and writes them), read apart from the
// code that runs them so codex-seat.mjs, which that code imports, can read them too.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { batchPaths } from './desk-env.mjs';

export const shadowFile = (slug) => join(batchPaths(slug).state, 'shadow-review.json');

export function loadShadows(file) {
  try {
    const q = JSON.parse(readFileSync(file, 'utf8'));
    return { v: 1, items: q?.items ?? {}, summary_at: q?.summary_at ?? null };
  } catch { return { v: 1, items: {}, summary_at: null }; }
}

// The items of repo `slug`'s shadow-review.json ({} where there is none or it cannot be read).
export const shadowItems = (slug) => loadShadows(shadowFile(slug)).items;
