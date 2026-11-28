// A write a parked worker waits for the person to approve (a park's `approve`, batch-state.mjs
// approveOf): its gate block, the exact text in a mono block with Copy (screen-spec §4.4), as the Inbox
// and the ticket page's Jira tab both show it.
import { Button, useCopy } from './system.jsx';

export const WRITE_WORDS = { 'jira-comment': 'Jira comment', 'jira-transition': 'Jira transition', 'jira-edit': 'Jira edit', 'jira-ticket': 'New Jira ticket',
  'pr-body': 'PR description', 'pr-review': 'PR review' };
// A write that goes to Jira, the rest going to GitHub.
export const isJiraWrite = (approve) => /^jira-/.test(approve?.kind ?? '');

export function GateBlock({ approve }) {
  const [copied, copy] = useCopy();
  const what = WRITE_WORDS[approve.kind] ?? approve.kind.replace(/-/g, ' ');
  return (
    <div className="flex flex-col gap-1.5" data-gate="">
      <div className="flex items-center">
        <span className="text-xs font-medium text-foreground">{what}{approve.target ? ` on ${approve.target}` : ''}</span>
        <span className="flex-1" />
        <Button variant="outline" aria-label="Copy the exact text"
          onClick={() => copy(approve.body)}>{copied ? 'Copied' : 'Copy'}</Button>
      </div>
      <pre className="m-0 rounded-md border border-border bg-subtle px-3 py-2.5 font-mono text-[12.5px] leading-5 break-words whitespace-pre-wrap">{approve.body}</pre>
      <span className="text-xs text-muted-fg">This is the exact text that will be posted.</span>
    </div>
  );
}
