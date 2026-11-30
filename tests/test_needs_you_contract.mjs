// suite: needs-you item contract (what is blocked, why you, the recommendation, if silent)
// layer: L1
import { FIELDS, CONTRACT_KEYS, BUILD_WITHOUT, WAITS, checkItem, contractOf, byRoot, pushTicket, pushList, missingText } from '../desk/bin/needs-you-contract.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const full = { blocked: 'DS-9 and its PR', why_you: 'only you hold the Stripe login', recommendation: 'rotate it today', if_silent: 'DS-9 waits' };

// AC1: an item missing any field is refused, naming each one.
t('the four fields, in order', FIELDS.map(([k]) => k).join(), 'blocked,why_you,recommendation,if_silent');
t('an item stating all four passes', checkItem(full).ok, true);
for (const [k, words, flag] of FIELDS) {
  const r = checkItem({ ...full, [k]: '' });
  t(`AC1 missing ${k} is refused, naming it in words and by flag`, `${r.ok} ${r.missing.join()} ${r.line}`, `false ${k} refused: it does not say ${words} (${flag})`);
}
t('AC1 blank space is no field', checkItem({ ...full, why_you: '  \n ' }).missing.join(), 'why_you');
t('AC1 several missing are each named', checkItem({ blocked: 'DS-9' }).line,
  'refused: it does not say why it needs you, the recommendation and what desk does if you are silent (--why, --recommendation and --if-silent)');

// AC2: a reversible manual blocker with no if-silent line builds without it.
const rev = checkItem({ ...full, if_silent: null, reversible: true });
t('AC2 a reversible blocker with no if-silent line passes, building without it', `${rev.ok} ${rev.contract.if_silent}`, `true ${BUILD_WITHOUT}`);
t('AC2 the line is the one the ticket gives', BUILD_WITHOUT, 'build now without it, and wire it in when you answer');
t('AC2 its own if-silent line stands', checkItem({ ...full, reversible: true }).contract.if_silent, 'DS-9 waits');
t('an ask keeps the four fields and whether it is reversible', CONTRACT_KEYS.join(), 'blocked,why_you,recommendation,if_silent,reversible');
t('what an item leaves out, in words, in field order', missingText(['if_silent', 'blocked']), 'it does not say what is blocked and what desk does if you are silent');
t('AC2 negative control: not reversible, it is still refused', checkItem({ ...full, if_silent: '' }).ok, false);

// A listed item's contract, from what its line already says.
const listed = { t: { key: 'V-1' }, need: 'PR #121 needs approval.', behind: 2, actions: [['done', null], ['resume', 'a worker can finish it']] };
const c = contractOf(listed);
t('a listed item is blocked on its key and the tickets behind it', c.blocked, 'V-1 and 2 tickets waiting behind it');
t('its need says why it needs you, and its recommended action is the recommendation', `${c.why_you} | ${c.recommendation}`, 'PR #121 needs approval. | resume: a worker can finish it');
t('with no if-silent line of its own it waits', `${c.if_silent} ${c.missing.length}`, `${WAITS} 0`);
t('one with no recommended action says the recommendation is missing', contractOf({ ...listed, actions: [['done', null]] }).missing.join(), 'recommendation');
t('a reversible listed item builds without it', contractOf({ ...listed, reversible: true }).if_silent, BUILD_WITHOUT);
t('its own fields win', contractOf({ ...listed, ...full }).blocked, 'DS-9 and its PR');

// AC3: three items sharing one root are one item naming the three dependants.
const b1 = { word: 'b1' }, b2 = { word: 'b2' };
const it = (k, r, cause) => ({ t: { key: k }, r, cause });
const items = [it('A', b1, 'approval:x'), it('B', b1, null), it('C', b1, 'approval:x'), it('D', b1, 'approval:x'), it('E', b1, 'base:y'), it('F', b2, 'approval:x')];
const g = byRoot(items);
t('AC3 three sharing a root are one item, the first standing for them, naming all three', g.map((i) => `${i.t.key}${i.dependants ? `[${i.dependants.join()}]` : ''}`).join(' '), 'A[A,C,D] B E F');
t('AC3 the item standing for them carries the members themselves', g[0].members.map((m) => m.t.key).join(), 'A,C,D');
t('AC3 negative control: the same cause in another batch is another root, and the input is left as it was', `${g.at(-1).t.key} ${items.some((i) => i.dependants)}`, 'F false');

// AC4: an item claimed by a live interactive session is left out of the push list.
t('a push names its ticket, or an urgent key gives it', `${pushTicket({ key: 'ask:acme:x', ticket: 'K-1' })} ${pushTicket({ key: 'urgent:acme__web:K-2' })} ${pushTicket({ key: 'digest:acme' })}`, 'K-1 K-2 null');
const pushes = [{ key: 'urgent:acme__web:K-2', text: 'K-2: PRODUCTION BROKEN: checkout 500s' }, { key: 'ask:acme__web:K-3@x', text: 'K-3: which copy?', ticket: 'K-3' }, { key: 'the pass failed', text: 'the pass failed' }];
const claims = { 'K-2': 'sess-7' };
const p = pushList(pushes, (k) => claims[k] ?? null);
t('AC4 a push for a claimed ticket is left out, naming the session', `${p.push.map((x) => x.key).join(' | ')} || ${p.left.map((x) => `${x.key} ${x.session}`).join()}`,
  'ask:acme__web:K-3@x | the pass failed || urgent:acme__web:K-2 sess-7');
t('AC4 negative control: nothing claimed, every push stays', pushList(pushes, () => null).push.length, 3);
t('each push kept carries its contract', `${p.push[0].contract.blocked} | ${p.push[0].contract.why_you}`, 'K-3 | K-3: which copy?');

if (fails) { console.log(`${fails} failed`); process.exit(1); }
