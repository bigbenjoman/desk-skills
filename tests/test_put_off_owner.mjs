// suite: put-off owner (an item holding tickets is put off only with an owner named; one holding none as it is)
// layer: L1
// covers: desk/bin/put-off-owner.mjs
// put-off-owner.mjs's rules on plain values: no fixture, no files.
import { HOLDS_BACK, holdingWords, ownerOf, stillWords, unownedRefusal } from '../desk/bin/put-off-owner.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

t('DS-1112 AC1 a put-off with no owner on an item holding 4 is refused, naming the 4',
  unownedRefusal(4, null), 'it holds 4 tickets, so putting it off names who owns it: not-now "<owner>". Nothing was recorded.');
t('DS-1112 AC1 holding 1, the refusal says 1 ticket', /^it holds 1 ticket, /.test(unownedRefusal(1, null) ?? ''), true);
t('DS-1112 AC1 a waiting names its own verb', /: waiting "<owner>"\./.test(unownedRefusal(2, null, 'waiting') ?? ''), true);
t('DS-1112 AC1 an owner named is taken', unownedRefusal(4, 'Ben'), null);
t('DS-1112 AC2 an item holding none is put off with no owner, as today', unownedRefusal(0, null), null);
t('DS-1112 AC2 an unknown count holds none', unownedRefusal(undefined, null), null);

t('DS-1112 the owner is the action\'s text, trimmed', ownerOf('  Ben Lavender '), 'Ben Lavender');
t('DS-1112 blank text names no owner', [ownerOf(''), ownerOf('   '), ownerOf(null), ownerOf(undefined)], [null, null, null, null]);

t('DS-1112 AC3 one held ticket is enough to hold back work', HOLDS_BACK, 1);
t('DS-1112 AC3 holding one, the item says so in the singular', holdingWords(1), '1 ticket waits behind it, so it is listed though you put it off');
t('DS-1112 AC3 holding several, in the plural', holdingWords(3), '3 tickets wait behind it, so it is listed though you put it off');
t('DS-1112 AC3 a put-off reply holding one says it stays listed', stillWords(1), ' It is still listed while any ticket waits behind it (1 does now).');
t('DS-1112 AC3 holding 9', stillWords(9), ' It is still listed while any ticket waits behind it (9 do now).');
t('DS-1112 AC3 holding none, the reply adds nothing', stillWords(0), '');

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
