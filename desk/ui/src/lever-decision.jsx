// The Inbox's lever item (canvas docs/design/levers-pages board 7, screen-spec §11b.3): a lever desk paused
// in a repo, answered with levers decide <repo> <lever> <choice> through desk-ui's levers route, and undone
// with levers undo <repo> <lever>. Off everywhere runs levers decide once per repo the lever is on in,
// after an inline confirm, each repo with its own ✓ or ✕. Every result shows the command's output as written.
// One item holds every question open on the lever there, its latest check, and a command to copy for each
// answer that isn't a levers decide.
import { useState } from 'react';
import { Afresh } from './boards.jsx';
import { waited } from './frame.jsx';
import { Button, clock, Command, resultOf, WriteButton } from './system.jsx';
import { listed } from './words.js';

const EVERYWHERE = 'everywhere';
export const decideCommand = (repo, lever, choice) => `levers decide ${repo} ${lever} ${choice}`;
export const undoCommand = (repo, lever) => `levers undo ${repo} ${lever}`;

// One levers decide or undo in `repo` (a repo's name, as Desk shows it) through desk-ui's levers route,
// `body` its { op, lever, choice? }. -> resultOf's { phase, out, message }
export async function runLever(get, snapshot, repo, body) {
  const slug = (snapshot?.repos ?? []).find((r) => r.name === repo)?.slug;
  if (!slug) return { phase: 'failed', out: '', message: `Desk can't find ${repo} among its repos, so it can't run this.` };
  try {
    return await resultOf(await get(`/api/repos/${encodeURIComponent(slug)}/levers`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  } catch { return { phase: 'failed', out: '', message: "Desk couldn't reach its server, so nothing ran. Try again once it's back." }; }
}

// The item's answers: each `levers decide` choice it offers, then off everywhere where it offers that.
function leverOptions(item) {
  const { lever: l, repo } = item;
  const own = item.choices.map(({ choice }) => ({
    id: choice, choice, repos: [repo],
    label: choice === 'off' ? `Keep ${l} off in ${repo}` : choice === 'trial' ? `Try ${l} again in ${repo}` : `Set ${l} to ${choice} in ${repo}`,
    sub: choice === 'off' ? 'desk won’t test it again until you change this.' : null,
    button: choice === 'off' ? 'Keep it off' : choice === 'trial' ? 'Try it again' : `Set it to ${choice}`,
    done: choice === 'off' ? `keep ${l} off in ${repo}` : choice === 'trial' ? `try ${l} again in ${repo}` : `set ${l} to ${choice} in ${repo}`,
    shows: choice === 'off' ? `Levers shows ${l} as Off in ${repo} after its next build.` : choice === 'trial' ? `Levers shows ${l} as being tested in ${repo} after its next build.`
      : `Levers shows ${l} as ${choice} in ${repo} after its next build.`,
  }));
  const all = item.everywhere ?? [];
  if (all.length < 2) return own;
  return [...own, { id: EVERYWHERE, choice: 'off', repos: all, label: `Turn ${l} off everywhere`, sub: `In ${listed(all)}.`,
    button: `Turn off in ${all.length} repos…`, done: `turn ${l} off in ${all.length} repos`, shows: `Levers shows ${l} as Off in each after its next build.` }];
}

// What a run's line says, ✓ or ✕, with the command and its output as written.
function Run({ run }) {
  const ok = run.phase === 'done';
  return (
    <li className="flex flex-col gap-1" data-run={run.repo} data-ok={ok ? '' : undefined}>
      <span className="flex items-center gap-2 text-[13px]">
        <span aria-hidden="true" className={`font-semibold ${ok ? 'text-done' : 'text-fail'}`}>{ok ? '✓' : '✕'}</span>
        <span className="font-medium">{run.repo}</span>
        <code className="font-mono text-xs text-muted-fg">{run.command}</code>
      </span>
      <pre className="m-0 ml-5 font-mono text-[12.5px] break-words whitespace-pre-wrap">{run.out || run.message}</pre>
    </li>
  );
}

// `result` is the Inbox's record of this item's last write: { phase: 'busy' | 'done' | 'failed' | 'undone',
// option, runs: [{ repo, command, phase, out, message }], at, undo? }. `decide(item, option)` runs the
// option's commands, `undo(item)` levers undo in the item's repo, `go` opens another screen.
export function LeverDetail({ item, result, decide, undo, go }) {
  const options = leverOptions(item);
  const [chosen, setChosen] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const o = options.find((x) => x.id === chosen) ?? null;
  const busy = result?.phase === 'busy' || result?.undo?.phase === 'busy';
  const done = result?.phase === 'done';
  const commands = o ? o.repos.map((r) => decideCommand(r, item.lever, o.choice)) : [];
  const act = () => {
    if (!o || busy) return;
    if (o.id === EVERYWHERE && !confirming) { setConfirming(true); return; }
    setConfirming(false);
    decide(item, o);
  };
  const pick = (id) => { setChosen(id); setConfirming(false); };
  // What a newer Levers build can say differently of the same item: its parts are then drawn afresh, not moved.
  const says = JSON.stringify([item.question, item.text, item.asks, item.checks, item.pair, item.choices, item.commands, item.everywhere]);
  const asks = (item.asks ?? [{ text: item.text }]).filter((q) => q.text);

  return (
    <article className="flex min-h-0 flex-1 flex-col overflow-auto" aria-label={`${item.lever} in ${item.repo}`} data-lever-detail=""><Afresh by={says}>
      <header className="flex flex-col gap-2 border-b border-border px-5 py-4">
        <div className="flex items-center gap-2 text-[13px]">
          <span aria-hidden="true" className="text-needs">◆</span>
          <span className="font-mono font-medium text-needs">{item.lever}</span>
          <span className="rounded border border-border bg-muted px-1.5 text-xs text-muted-fg">lever</span>
          <span className="text-muted-fg">{item.repo}{item.since ? ` · waiting ${waited(item.since)}` : ''}</span>
        </div>
        <h2 className="text-[15px] leading-[22px] font-semibold">{item.question}</h2>
      </header>
      <div className="flex flex-col gap-4 px-5 py-4">
        {asks.map((q) => (
          <p key={`${q.at}${q.text}`} className="rounded-md border-l-4 border-needs-solid bg-needs-bg px-4 py-3 text-[13.5px] leading-[21px]" data-evidence="">
            {asks.length > 1 && <span className="block text-[13px] text-muted-fg">Asked {waited(q.at)} ago</span>}{q.text}
          </p>
        ))}
        {item.checks?.length > 0 && (
          <ul className="flex flex-col gap-1 text-[13px] leading-[19px]" data-checks="">
            {item.checks.map((c) => <li key={c.head} className="break-words"><span className="font-medium">{c.head}:</span> <span className="text-muted-fg">{c.text}</span></li>)}
          </ul>
        )}
        <div>
          {/* A pair has no page of its own: its levers are on the Levers board. */}
          <Button variant="outline" onClick={() => go?.(item.pair ? '/levers/levers' : `/levers/${encodeURIComponent(item.lever)}`)}>{item.pair ? 'Levers board' : `${item.lever} in Levers`}</Button>
        </div>
        {done ? (
          <Recorded item={item} result={result} undo={undo} />
        ) : (
          <>
            {result?.phase === 'undone' && <UndoOut undo={result.undo} />}
            <fieldset className="flex flex-col gap-2" disabled={busy}>
              <legend className="mb-2 text-[13px] text-muted-fg">Your choice</legend>
              {options.map((x) => (
                <label key={x.id} className={`flex cursor-default gap-3 rounded-lg border px-3.5 py-3 ${x.id === chosen ? 'border-foreground shadow-[0_0_0_1px_var(--foreground)]' : 'border-border'}`}>
                  <input type="radio" data-place={x.id} name={`lever-${item.id}`} value={x.id} checked={x.id === chosen} onChange={() => pick(x.id)} className="mt-1" />
                  <span className="flex flex-col gap-0.5">
                    <span className="text-[13.5px] font-medium">{x.label}</span>
                    {x.sub && <span className="text-[13px] text-muted-fg">{x.sub}</span>}
                  </span>
                </label>
              ))}
            </fieldset>
            {confirming && o?.id === EVERYWHERE ? (
              <div role="alertdialog" aria-label={`Turn ${item.lever} off everywhere`} className="flex flex-col gap-2.5 rounded-lg border border-needs-bd bg-needs-bg px-3.5 py-3 text-[13px]" data-confirm="">
                <p className="font-semibold">Turn {item.lever} off in {listed(o.repos)}? Each repo gets its own override. To undo it, undo it in each repo.</p>
                <ul className="flex flex-col gap-1">{commands.map((c) => <li key={c}><code className="font-mono text-[12.5px]">{c}</code></li>)}</ul>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => setConfirming(false)}>Keep deciding</Button>
                  <WriteButton variant="primary" data-place="confirm" onClick={act}>Turn off in {o.repos.length} repos</WriteButton>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <WriteButton variant="primary" data-place="answer" disabled={!o || busy} onClick={act}>{busy ? 'Running…' : o ? o.button : 'Choose an answer'}</WriteButton>
              </div>
            )}
            {o && (
              <p className="font-mono text-[12.5px] text-muted-fg" data-runs="">
                Runs: {commands.join(' · ')}<span className="font-sans"> · Records {item.pair ? 'your call' : 'an override'} in levers.jsonl and a line in decisions.jsonl.</span>
              </p>
            )}
            {item.commands?.length > 0 && (
              <section aria-label="Answers to run in a terminal" className="flex flex-col gap-3 border-t border-border pt-4" data-commands="">
                <p className="text-[13px] text-muted-fg">Or run one of these in a terminal.{asks.length > 1 && ' Each answers only its own question, where a choice above answers them all.'}</p>
                {item.commands.map((c) => (
                  <div key={c.command} className="flex flex-col gap-1.5">
                    <span className="text-[13.5px] font-medium">{c.title}</span>
                    <span className="text-[13px] text-muted-fg">{c.does}</span>
                    <Command text={c.command} />
                  </div>
                ))}
              </section>
            )}
            {result?.phase === 'failed' && (
              <div role="alert" className="flex flex-col gap-2 rounded-lg border border-fail-bd bg-fail-bg px-3.5 py-3 text-[13px]" data-outcome="failed">
                <span className="font-semibold">Nothing was recorded for {item.lever} in {listed(result.runs.filter((r) => r.phase !== 'done').map((r) => r.repo))}.</span>
                <ul className="flex flex-col gap-2">{result.runs.map((r) => <Run key={r.repo} run={r} />)}</ul>
              </div>
            )}
          </>
        )}
      </div>
    </Afresh></article>
  );
}

// What an undo said: the command run, then its output as written.
export function UndoOut({ undo }) {
  if (!undo || undo.phase === 'busy') return null;
  const ok = undo.phase === 'done';
  return (
    <div role={ok ? 'status' : 'alert'} className={`flex flex-col gap-1.5 rounded-lg border px-3.5 py-3 text-[13px] ${ok ? 'border-border bg-subtle' : 'border-fail-bd bg-fail-bg'}`} data-undo-out={ok ? 'ok' : 'failed'}>
      <span className="font-semibold">{ok ? `Ran ${undo.command}` : `${undo.command} didn’t undo it`}</span>
      <pre className="m-0 font-mono text-[12.5px] break-words whitespace-pre-wrap">{undo.out || undo.message}</pre>
    </div>
  );
}

function Recorded({ item, result, undo }) {
  const o = result.option;
  const busy = result.undo?.phase === 'busy';
  return (
    <div className="flex flex-col gap-3" data-recorded="">
      <div role="status" className="flex gap-2.5 rounded-lg border border-done-bd bg-done-bg px-3.5 py-3 text-[13px] leading-[19px]">
        <span aria-hidden="true" className="font-semibold text-done">✓</span>
        <span><span className="font-semibold">Recorded: {o.done}, at {clock(result.at)}.</span> {o.shows}</span>
      </div>
      <ul className="flex flex-col gap-2">{result.runs.map((r) => <Run key={r.repo} run={r} />)}</ul>
      <UndoOut undo={result.undo} />
      {/* levers undo takes one lever: a call on a pair is changed by deciding it again. */}
      {item.pair
        ? <p className="text-[13px] text-muted-fg">To change this call, decide it again once Levers asks.</p>
        : <div><WriteButton variant="outline" disabled={busy} onClick={() => undo(item)}>{busy ? 'Undoing…' : 'Undo this decision'}</WriteButton></div>}
    </div>
  );
}
