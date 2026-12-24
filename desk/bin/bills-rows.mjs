// The Bills tab's rows and supplier sums (desk-q-model.mjs billsJson), each saying whether a bill behind it was
// read this month. A bill is one source of costs.md: a GitHub repo, a Vercel team, an AWS profile or a Neon org.
// What no name owns is a bill of its own where a supplier charges it apart: a GitHub account's remainder is its own
// call, and a Vercel team's or Neon org's plan is charged to no name where the team or org bills several.
import { SUPPLIERS } from './costs.mjs';
import { andList } from './needs-you-contract.mjs';

// The profile that holds AWS profile `key`'s figures: itself, or the one covering it, through any that are
// themselves covered. Profiles that only cover each other hold none.
function holderOf(profiles, key) {
  const seen = new Set();
  let at = key;
  while (profiles[at]?.covered && !seen.has(at)) { seen.add(at); at = profiles[at].covered; }
  return profiles[at];
}

// Whether each supplier's source `e` was read for `month`, by supplier. A source charged nothing was read.
function readFor(cache, month) {
  const { github, vercel, aws, neon } = cache ?? {};
  const now = (period) => period?.year === month.year && period?.month === month.month;
  const inOrg = (o) => !!o?.usage && !o.cantRead && now(o.period);
  const org = (e) => now(neon?.period) && (e.plan === 'free' || inOrg(neon.orgs?.[e.orgId]));
  return {
    github: (e) => now(github?.period) && typeof github.repos?.[e.key]?.total === 'number',
    account: (name) => now(github?.period) && typeof github.shared?.[name]?.total === 'number',
    vercel: (e) => now(vercel?.period) && !!vercel.teams?.[e.teamId]?.lines,
    aws: (e) => { const p = holderOf(aws?.profiles ?? {}, e.key); return !!p?.lines && now(p.period); },
    // An org's use can be read and a name on it still have no figure, as a unit has no price (cost-cache.mjs neonCharges).
    neon: (e) => org(e) && typeof neon.names?.[e.name]?.total === 'number',
    org,
  };
}

// The suppliers with a charge no name owns that was not read.
function sharedLacks(entries, read) {
  const of = (s) => entries.filter((e) => e.supplier === s);
  const severalNames = (list, e, key) => list.some((o) => o[key] === e[key] && o.name !== e.name);
  const lacks = {
    github: of('github').some((e) => e.readable !== false && !read.account(e.account)),
    vercel: of('vercel').some((e) => severalNames(of('vercel'), e, 'teamId') && !read.vercel(e)),
    neon: of('neon').some((e) => e.fee > 0 && severalNames(of('neon'), e, 'orgId') && !read.org(e)),
  };
  return SUPPLIERS.filter((s) => lacks[s]);
}

// `charges` is chargesByName's; `label` names each supplier; `tagOf(x)` and `isStale(x)` are Costs' own for a name.
// A row is `unread` where a bill of it was not read, so its `total` is null or short; with every bill read and no
// figure it is `free` on a free plan, else `uncharged`: its bill is counted under another name, or was nothing.
//   -> { rows: [{ name, total | null, note | null, stale, unread?, free?, uncharged? }],
//        suppliers: [{ supplier, label, total | null, unread? }] }
export function billRows({ cache, costs, charges, sharedNote, label, tagOf, isStale }) {
  const { entries } = costs;
  const read = readFor(cache, charges.period);
  const notRead = (suppliers, what) => `◌ ${andList(suppliers.map((s) => label[s]))} ${what} not read`;
  const short = new Set();
  const rows = charges.names.map((x) => {
    const mine = entries.filter((e) => e.name === x.name);
    const lacks = SUPPLIERS.filter((s) => x.cantRead?.supplier === s || mine.some((e) => e.supplier === s && !read[s](e)));
    for (const s of lacks) short.add(s);
    const row = { name: x.name, total: x.total, note: !x.cantRead && lacks.length ? notRead(lacks, 'bill') : tagOf(x), stale: isStale(x) };
    if (lacks.length) return { ...row, unread: true };
    if (x.total != null) return row;
    if (x.free || x.freePlan) return { ...row, free: true };
    const under = [...new Set(mine.filter((e) => e.supplier === 'aws').map((e) => holderOf(cache.aws.profiles, e.key).name))];
    return { ...row, uncharged: true, note: under.length ? `AWS bill counted under ${andList(under)}` : 'Nothing charged this month' };
  });
  const lacks = sharedLacks(entries, read);
  for (const s of lacks) short.add(s);
  if (charges.shared != null || lacks.length) {
    rows.push({ name: 'shared', total: charges.shared, note: [lacks.length ? notRead(lacks, 'shared bill') : null, sharedNote].filter(Boolean).join(' · ') || null, stale: false, ...(lacks.length ? { unread: true } : {}) });
  }
  const none = [...short].filter((s) => !charges.suppliers.some((r) => r.supplier === s)).map((supplier) => ({ supplier, total: null }));
  return { rows, suppliers: [...charges.suppliers, ...none].map((s) => ({ supplier: s.supplier, label: label[s.supplier], total: s.total, ...(short.has(s.supplier) ? { unread: true } : {}) })) };
}
