// desk-ui's reads of the token log with the rounds it lacks, which desk-ui.mjs runs in one worker thread
// (desk-ui-offthread.mjs offThread): the first read after a start parses every worker log the token log
// has no line for, in one go. The thread is never closed for being idle, as token-log.mjs keeps what each
// log gave in it. Every argument and answer is plain data.
import { allBatches } from './batches.mjs';
import * as E from './desk-env.mjs';
import { readTokenLog, ticketRounds, tokensView, withUnrecorded } from './token-log.mjs';

// (slug) -> that repo's batch state folders, whose worker logs hold the rounds the token log lacks;
// a repo whose batches can't be listed reads from its token log alone.
const statesOf = (slug) => { try { return allBatches(slug).map((b) => b.state); } catch { return []; } };

const READS = {
  // Usage & costs' window: tokensView of { repo, days, now, repos }.
  window: (of) => tokensView({ ...of, statesOf }),
  // One ticket's Cost tab: ticketRounds of { repo, ticket }.
  ticket: ({ repo, ticket }) => ticketRounds(withUnrecorded(readTokenLog(), { repos: [repo], statesOf, ticket }), { repo, ticket }),
};
export function costsWork(read, of) {
  E.forgetReads(); // this thread outlives edits to the machine profile and configs
  return READS[read](of);
}
