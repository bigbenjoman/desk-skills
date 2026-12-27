// What triage's semantic checks ask (triage-checker.mjs has the request and the reply's shape), apart from
// who is asked, so the admission-model lever's record (admission-model.mjs) can tell one wording from another.
import { createHash } from 'node:crypto';
import { SEMANTIC_OPENING } from './prompt-openings.mjs';

export const VERSION = 1;
export const KINDS = Object.freeze(['scope', 'prior-art']);
export const VERDICTS = Object.freeze(['pass', 'fail', 'unsure']);

// What each kind asks, sent in the request so every implementation asks the same question.
export const QUESTIONS = Object.freeze({
  scope: 'Does the ticket\'s scope match the code? pass: the files, commands and behaviour it names exist as it describes them, or are plainly the new work it asks for, so it can be built as written. fail: it describes code that is not as it says (a named file, function, command or behaviour is missing or different), so its scope needs correcting before work starts.',
  'prior-art': 'Does the ticket repeat earlier work? pass: nothing on the base or in its history already does what it asks. fail: a commit, a merged pull request or existing code already does what it asks, in whole or in part.',
});

export function requestFor({ ticket, kind, text, repo }) {
  return { version: VERSION, ticket, kind, question: QUESTIONS[kind], text, repo };
}

export const semanticPrompt = (request) => `${SEMANTIC_OPENING}Read code on the requested base. Return only JSON with verdict (pass, fail or unsure), evidence (array of strings), confidence (0 to 1). Do not edit files or delegate.\n${JSON.stringify(request)}`;

// The wording `kind` is asked in, whatever the ticket and repo: it changes when the prompt does.
export const promptId = (kind) => createHash('sha256').update(semanticPrompt(requestFor({ ticket: '', kind, text: '', repo: null }))).digest('hex').slice(0, 12);
