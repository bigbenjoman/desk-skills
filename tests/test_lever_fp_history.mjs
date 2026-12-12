// suite: lever fingerprint history (the recount's map from each old whole-file fingerprint to today's part-only one)
// layer: L2
// covers: desk/bin/lever-fp-history.mjs
// historyMap reads a scratch git repository's history through git, so each case starts git as a process.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { codeFingerprint } from '../desk/bin/lever-registry.mjs';
import { historyMap, mapFp, changedCode } from '../desk/bin/lever-fp-history.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const files = (o) => (p) => (Object.hasOwn(o, p) ? Buffer.from(o[p]) : null);
const PART = [{ path: 'a.sh', part: 'p' }];
const marked = (inside, outside = 'echo before') => `${outside}\n# lever-part: p start\n${inside}\n# lever-part: p end\necho after\n`;
const fpOf = (o, code = PART) => codeFingerprint(code, files(o));

// The recount's map: each version of the file in git whose part was today's maps to today's fingerprint.
const G = scratch('lever-fp-history-');
const git = (...a) => execFileSync('git', ['-C', G, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
git('init', '-q');
const commit = (body, msg) => { writeFileSync(join(G, 'a.sh'), body); git('add', 'a.sh'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', msg); };
const v1 = 'echo before\nrun it\necho after\n';
const v2 = 'echo something else\nrun it\necho after\n';
const v3 = 'echo something else\nrun it twice\necho after\n';
[v1, v2, v3].forEach((b, i) => commit(b, `v${i + 1}`));
const INSTALLED = join(G, 'installed');
mkdirSync(INSTALLED);
writeFileSync(join(INSTALLED, 'a.sh'), marked('run it', 'echo moved on'));
const reg = { lv: { code: PART }, plain: { code: [{ path: 'a.sh' }] } };
const hm = historyMap({ checkout: G, registry: reg, resolve: (p) => join(INSTALLED, p) });
// A version's fingerprint as it was recorded before parts: the whole file, hashed as a whole file always is.
const whole = (body) => createHash('sha256').update(`a.sh\0${Buffer.byteLength(body)}\0`).update(body).digest('hex').slice(0, 16);
t('DS-1065 AC5 the versions whose part is today\'s map to today\'s part-only fingerprint', JSON.stringify(hm.levers.lv), JSON.stringify({ fp: fpOf({ 'a.sh': marked('run it') }).fp, from: [whole(v1), whole(v2)].sort() }));
t('DS-1065 AC5 a version whose part differs is not mapped', hm.levers.lv.from.includes(whole(v3)), false);
t('DS-1065 a lever with no part is left out of the map', 'plain' in hm.levers, false);
t('DS-1065 an old fingerprint reads through the map; any other as recorded', [mapFp(hm.levers, 'lv', whole(v1)), mapFp(hm.levers, 'lv', whole(v3))].join(' '), `${hm.levers.lv.fp} ${whole(v3)}`);
const noGit = historyMap({ checkout: join(G, 'nowhere'), registry: reg, resolve: (p) => join(INSTALLED, p) });
t('DS-1065 a checkout whose history cannot be read maps nothing, and says so', `${Object.keys(noGit.levers).length} ${/lv: the git history of a\.sh cannot be read/.test(noGit.notes[0] ?? '')}`, '0 true');

// Which of a lever's code files changed under a fingerprint a ticket recorded. b.sh is never
// changed in git; a.sh's versions are v1 to v3. Today a.sh is v3 marked as a part, b.sh as committed.
writeFileSync(join(G, 'b.sh'), 'echo b\n');
git('add', 'b.sh');
git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'b');
writeFileSync(join(INSTALLED, 'b.sh'), 'echo b\n');
const TWO = [{ path: 'a.sh', part: 'p' }, { path: 'b.sh' }];
const reg2 = { lv2: { code: TWO } };
const resolve = (p) => join(INSTALLED, p);
// Fingerprints as recorded then: before parts, each file whole; since, the part's text alone.
const wholeOf = (a, b) => createHash('sha256').update(`a.sh\0${Buffer.byteLength(a)}\0`).update(a).update(`b.sh\0${Buffer.byteLength(b)}\0`).update(b).digest('hex').slice(0, 16);
const oldPart = codeFingerprint(TWO, files({ 'a.sh': marked('run it twice'), 'b.sh': 'echo b\n' })).fp;
writeFileSync(join(G, 'a.sh'), marked('run it twice'));
git('add', 'a.sh');
git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'v4 marked');
writeFileSync(join(INSTALLED, 'a.sh'), marked('run it three times'));
// wrappers' own case: one file had its part, and the other was hashed whole until it was given one.
const MIX = [{ path: 'a.sh', part: 'p' }, { path: 'c.sh', part: 'p' }];
writeFileSync(join(G, 'c.sh'), 'echo c\n');
git('add', 'c.sh');
git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'c');
writeFileSync(join(INSTALLED, 'c.sh'), '# lever-part: p start\necho c\n# lever-part: p end\necho new\n');
writeFileSync(join(INSTALLED, 'a.sh'), marked('run it twice'));
const recorded = codeFingerprint([MIX[0], { path: 'c.sh' }], files({ 'a.sh': marked('run it twice'), 'c.sh': 'echo c\n' })).fp;
const mix = historyMap({ checkout: G, registry: { mix: { code: MIX } }, resolve }).levers;
t('DS-1601 a fingerprint of one file by its part and another whole maps to today\'s', mapFp(mix, 'mix', recorded), mix.mix.fp);
writeFileSync(join(INSTALLED, 'a.sh'), marked('run it three times'));
t('DS-1601 once a part is edited, that fingerprint names the files whose content differs', JSON.stringify(changedCode({ checkout: G, lever: 'mix', fps: [recorded], registry: { mix: { code: MIX } }, resolve })[recorded]), '["a.sh","c.sh"]');
const cc = changedCode({ checkout: G, lever: 'lv2', fps: [wholeOf(v1, 'echo b\n'), oldPart, 'ffffffffffffffff'], registry: reg2, resolve });
t('DS-1195 AC2 a whole-file fingerprint from before parts names the file whose version differs', JSON.stringify(cc[wholeOf(v1, 'echo b\n')]), '["a.sh"]');
t('DS-1195 AC2 a part-only fingerprint of an older part names that file', JSON.stringify(cc[oldPart]), '["a.sh"]');
t('DS-1195 AC2 a fingerprint no version hashes to is null', cc.ffffffffffffffff, null);
t('DS-1195 AC2 a lever the registry does not declare names nothing', JSON.stringify(changedCode({ checkout: G, lever: 'nope', fps: ['x'], registry: reg2, resolve })), '{"x":null}');

if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('all checks passed');
