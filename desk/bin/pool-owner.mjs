// One computer owns a subscription account that several computers share. Nothing yet fences two
// computers' starts against one account, so the machine profile's shared-accounts row names the owner
// (`<account> until <day> owner <computer>`, the same on each computer), and every other one starts no
// work on that account, here or in the cloud, until the day passes. An entry with no owner holds nothing.
import { loginAccount } from './logins.mjs';
import { SHARED_ACCOUNTS_KEY, sharedAccountsOf } from './machine.mjs';
import { hostname } from 'node:os';

// A computer's name as compared: lower case, without its domain (`Studio.local` is `studio`).
export const computerName = (name = hostname()) => String(name).trim().toLowerCase().split('.')[0];

// Why this computer may start nothing on the account `sub` (a logins.mjs subscription or login) spends, or
// null. `raw` is the shared-accounts row. A row that names an owner but does not read, or an account that
// cannot be read while the row gives another computer one, holds: neither shows this computer owns it.
export function poolHold(raw, sub, { now = Date.now(), host = computerName() } = {}) {
  const { accounts, problem } = sharedAccountsOf(raw);
  const said = (why) => `the shared account rule holds every spawn on this computer: ${why}`;
  if (problem) return /\sowner\b/.test(String(raw)) ? said(problem) : null;
  const elsewhere = accounts.filter((a) => a.owner && (a.until == null || now < a.until) && computerName(a.owner) !== host);
  if (!elsewhere.length || !sub) return null;
  const { email } = loginAccount(sub);
  const hit = email == null ? elsewhere[0] : elsewhere.find((a) => a.account === email);
  if (!hit) return null;
  const rule = `${SHARED_ACCOUNTS_KEY} gives ${hit.account} to ${hit.owner}, and this computer is ${host}`;
  return said(email == null ? `the account new work starts on cannot be read, and ${rule}` : rule);
}
