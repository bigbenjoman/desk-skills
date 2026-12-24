// One computer owns a subscription account that several computers share. Nothing yet fences two
// computers' starts against one account, so the machine profile's shared-accounts row names the owner
// (`<account> until <day> owner <computer>`, the same on each computer), and every other one starts no
// work on that account, here or in the cloud, until the day passes. An entry with no owner holds nothing,
// but where the computer measures its capacity (host-pressure.mjs) it holds until one is named.
import { loginAccount } from './logins.mjs';
import { SHARED_ACCOUNTS_KEY, sharedAccountsOf } from './machine.mjs';
import { hostname } from 'node:os';

// A computer's name as compared: lower case, without its domain (`Studio.local` is `studio`).
export const computerName = (name = hostname()) => String(name).trim().toLowerCase().split('.')[0];

// Why this computer may start nothing on the account `sub` (a logins.mjs subscription or login) spends, or
// null. `raw` is the shared-accounts row, `needOwner` whether an entry with no owner holds too. A row that
// names an owner (or needs one) but does not read, or an account that cannot be read while an entry holds,
// holds: neither shows this computer owns it.
export function poolHold(raw, sub, { now = Date.now(), host = computerName(), needOwner = false } = {}) {
  const { accounts, problem } = sharedAccountsOf(raw);
  const said = (why) => `the shared account rule holds every spawn on this computer: ${why}`;
  if (problem) return needOwner || /\sowner\b/.test(String(raw)) ? said(problem) : null;
  const holding = accounts.filter((a) => (a.until == null || now < a.until) && (a.owner ? computerName(a.owner) !== host : needOwner));
  if (!holding.length || !sub) return null;
  const { email } = loginAccount(sub);
  const hit = email == null ? holding[0] : holding.find((a) => a.account === email);
  if (!hit) return null;
  const rule = hit.owner ? `${SHARED_ACCOUNTS_KEY} gives ${hit.account} to ${hit.owner}, and this computer is ${host}`
    : `${SHARED_ACCOUNTS_KEY} lists ${hit.account} with no owner: add owner <computer> to it on each computer that shares it`;
  return said(email == null ? `the account new work starts on cannot be read, and ${rule}` : rule);
}
