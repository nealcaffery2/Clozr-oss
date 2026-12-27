// Offer band math. Run: npx tsx tools/offer-band.test.ts
import assert from 'node:assert/strict';
import {
  OFFER_BAND_GAP, bandOfRow, editOfferBand, handHoldColumns, handReleaseNote, heldOverMao, offerBand, offerBandColumns,
} from '../lib/offer-band';

assert.equal(OFFER_BAND_GAP, 20_000);

const pick = (b: ReturnType<typeof offerBand>) => ({ low: b.low, high: b.high });

assert.deepEqual(pick(offerBand({ mao: 172_000 })), { low: 152_000, high: 172_000 }, 'high = COMPR offer, low = offer − $20k');

assert.deepEqual(
  pick(offerBand({ mao: 119_876, low: 129_413, high: 119_876 })),
  { low: 99_876, high: 119_876 },
  'a band COMPR wrote low-above-high follows the MAO',
);

assert.deepEqual(
  pick(offerBand({ mao: 150_000, low: 130_000, high: 190_000 })),
  { low: 130_000, high: 150_000 },
  'nobody set them: the MAO the sliders moved is the high, low follows it',
);

// 403 Laurel St: Alex typed $60k / $80k under a $69,469 MAO.
const alex = offerBand({ mao: 69_469, low: 60_000, high: 80_000, lowSet: true, highSet: true });
assert.deepEqual(pick(alex), { low: 60_000, high: 80_000 }, 'a typed low and high are kept over the MAO');
assert.deepEqual(
  pick(offerBand({ mao: 75_000, low: 60_000, high: 80_000, lowSet: true, highSet: true })),
  { low: 60_000, high: 80_000 },
  'with no basis stored (before migration 570) a hand-set band stays',
);

assert.deepEqual(
  pick(offerBand({ mao: 69_469, low: 49_469, high: 85_000, highSet: true })),
  { low: 65_000, high: 85_000 },
  'a hand-set high pulls an untouched low with it',
);
assert.deepEqual(
  pick(offerBand({ mao: 69_469, low: 52_000, high: 69_469, lowSet: true })),
  { low: 52_000, high: 69_469 },
  'a hand-set low stays while the high tracks the MAO',
);
assert.deepEqual(pick(offerBand({ mao: 90_000, low: 52_000, high: 69_469, lowSet: true })), { low: 52_000, high: 90_000 });

// Editing.
const auto = { mao: 100_000, low: 80_000, high: 100_000 };
assert.deepEqual(pick(editOfferBand(auto, 'high', 110_000)), { low: 90_000, high: 110_000 }, 'typing the high');
assert.ok(editOfferBand(auto, 'high', 110_000).highSet && !editOfferBand(auto, 'high', 110_000).lowSet);
assert.deepEqual(pick(editOfferBand(auto, 'low', 70_000)), { low: 70_000, high: 100_000 }, 'typing the low');
const handHigh = { ...auto, high: 110_000, low: 90_000, highSet: true };
assert.deepEqual(pick(editOfferBand(handHigh, 'high', null)), { low: 80_000, high: 100_000 }, 'clearing a field hands it back to COMPR');
assert.equal(editOfferBand(handHigh, 'high', null).highSet, false);

// No MAO yet: what is stored stands.
assert.deepEqual(pick(offerBand({ low: 140_000, high: 155_000, lowSet: true, highSet: true })), { low: 140_000, high: 155_000 });
assert.deepEqual(pick(offerBand({ low: 155_000, high: 140_000 })), { low: 140_000, high: 155_000 }, 'a swapped pair is put right');
assert.deepEqual(pick(offerBand({ high: 150_000 })), { low: 130_000, high: 150_000 });
assert.deepEqual(pick(offerBand({})), { low: null, high: null });
assert.deepEqual(pick(offerBand({ mao: 0, low: -11_666, high: 39_618 })), { low: 0, high: 0 }, 'a zero MAO is an offer of nothing, not a negative low');

assert.deepEqual(offerBandColumns(offerBand({ mao: 172_000 })), { wholesale_offer: 152_000, institutional_offer: 172_000 });
assert.deepEqual(offerBandColumns(offerBand({})), {}, 'nothing to write is no write');

assert.deepEqual(
  bandOfRow({ mao: '69469', wholesale_offer: '60000', institutional_offer: '80000', offer_low_set_at: '2026-10-08T15:09:00Z', offer_high_set_at: null }),
  { mao: 69_469, arv: null, rehab: null, low: 60_000, high: 80_000, lowSet: true, highSet: false, basis: null },
);

// ---- Hand Held (migration 570), on the live deals in RECOMPUTE_DRY_RUN_2026-11-19.csv.
// 6758: rehab moved to $70,000 (MAO $61,181), then Alex typed an $85,000 high.
const d6758 = { mao: 61_181, arv: 234_987, rehab: 70_000, low: 41_181, high: 61_181 };
const typed = editOfferBand(d6758, 'high', 85_000);
assert.deepEqual(pick(typed), { low: 65_000, high: 85_000 }, 'typing the high holds it; the low follows it');
assert.deepEqual(typed.basis, { mao: 61_181, arv: 234_987, rehab: 70_000 }, 'typing stamps the numbers it was typed against');
assert.ok(typed.highSet && !typed.lowSet && typed.released === null);

// The deal as stored after that, and after 570's backfill (same thing: basis = current numbers).
const held6758 = { ...d6758, low: 65_000, high: 85_000, highSet: true, basis: { mao: 61_181, arv: 234_987, rehab: 70_000 } };
const same = offerBand({ ...held6758 });
assert.deepEqual(pick(same), { low: 65_000, high: 85_000 }, 'same rehab, ARV and MAO: kept');
assert.ok(same.highSet && same.released === null && handReleaseNote(same) === null);
assert.deepEqual(heldOverMao(same), { low: false, high: true }, 'held $23,819 above the MAO: kept, flagged red');

const rehabMoved = offerBand({ ...held6758, rehab: 75_000, mao: 57_848 });
assert.deepEqual(pick(rehabMoved), { low: 37_848, high: 57_848 }, 'rehab change: released to the new MAO / MAO − $20k');
assert.ok(!rehabMoved.highSet && !rehabMoved.lowSet && rehabMoved.basis === null);
assert.deepEqual(heldOverMao(rehabMoved), { low: false, high: false });
assert.equal(
  handReleaseNote(rehabMoved),
  'Hand held $85,000 released: rehab changed $70,000 -> $75,000, MAO changed $61,181 -> $57,848, offer now $57,848 (low $37,848)',
);
assert.deepEqual(
  handHoldColumns(rehabMoved, { offer_high_set_at: '2026-11-19T18:38:18Z' }, 'now'),
  { offer_low_set_at: null, offer_high_set_at: null, offer_hand_basis: null },
  'a release clears the hold columns',
);
assert.deepEqual(
  handHoldColumns(same, { offer_high_set_at: '2026-11-19T18:38:18Z' }, 'now'),
  { offer_low_set_at: null, offer_high_set_at: '2026-11-19T18:38:18Z', offer_hand_basis: { mao: 61_181, arv: 234_987, rehab: 70_000 } },
  'a kept hold keeps when it was typed',
);

// 6754: $70,000 high typed at ARV $180,572 / rehab $44,500 / MAO $64,755.
const held6754 = { mao: 64_755, arv: 180_572, rehab: 44_500, low: 50_000, high: 70_000, highSet: true, basis: { mao: 64_755, arv: 180_572, rehab: 44_500 } };
assert.deepEqual(pick(offerBand(held6754)), { low: 50_000, high: 70_000 }, 'backfilled basis does not release');
const arvMoved = offerBand({ ...held6754, arv: 190_000 });
assert.deepEqual(pick(arvMoved), { low: 44_755, high: 64_755 }, 'ARV change: released');
assert.equal(handReleaseNote(arvMoved), 'Hand held $70,000 released: ARV changed $180,572 -> $190,000, offer now $64,755 (low $44,755)');

// 6756: $165,000 high typed at MAO $163,636.
const held6756 = { mao: 163_636, arv: 350_991, rehab: 70_000, low: 145_000, high: 165_000, highSet: true, basis: { mao: 163_636, arv: 350_991, rehab: 70_000 } };
assert.deepEqual(pick(offerBand(held6756)), { low: 145_000, high: 165_000 }, 'backfilled basis does not release');
assert.deepEqual(heldOverMao(offerBand(held6756)).high, true, '$1,364 above the MAO is flagged');
const maoMoved = offerBand({ ...held6756, mao: 170_000 });
assert.deepEqual(pick(maoMoved), { low: 150_000, high: 170_000 }, 'MAO-only change (a fee or comp edit): released');
assert.equal(handReleaseNote(maoMoved), 'Hand held $165,000 released: MAO changed $163,636 -> $170,000, offer now $170,000 (low $150,000)');

// Reset (the Hand Held chip) still hands the side back, and drops the basis.
const reset = editOfferBand(held6758, 'high', null);
assert.deepEqual(pick(reset), { low: 41_181, high: 61_181 }, 'reset follows COMPR again');
assert.ok(!reset.highSet && reset.basis === null && reset.released === null);

// Both sides held: one basis, one release.
const both = offerBand({ mao: 69_469, arv: 200_000, rehab: 30_000, low: 60_000, high: 80_000, lowSet: true, highSet: true, basis: { mao: 69_469, arv: 200_000, rehab: 30_000 } });
assert.deepEqual(pick(both), { low: 60_000, high: 80_000 });
const bothMoved = offerBand({ mao: 72_000, arv: 200_000, rehab: 28_000, low: 60_000, high: 80_000, lowSet: true, highSet: true, basis: both.basis });
assert.deepEqual(pick(bothMoved), { low: 52_000, high: 72_000 });
assert.equal(handReleaseNote(bothMoved), 'Hand held $60,000 / $80,000 released: rehab changed $30,000 -> $28,000, MAO changed $69,469 -> $72,000, offer now $72,000 (low $52,000)');
assert.equal(
  handReleaseNote(offerBand({ mao: 90_000, low: 52_000, high: 69_469, lowSet: true, basis: { mao: 69_469, arv: null, rehab: null } })),
  'Hand held low $52,000 released: MAO changed $69,469 -> $90,000, offer now $90,000 (low $70,000)',
);

// A number not known when the side was typed is not compared; it fills the basis.
const blanks = offerBand({ mao: 69_469, arv: 200_000, rehab: 30_000, low: 60_000, high: 80_000, highSet: true, basis: { mao: null, arv: null, rehab: null } });
assert.ok(blanks.highSet && blanks.released === null);
assert.deepEqual(blanks.basis, { mao: 69_469, arv: 200_000, rehab: 30_000 });
// A write that does not know the ARV or rehab compares only what it knows.
assert.ok(offerBand({ ...held6758, arv: undefined, rehab: null }).highSet);
// No basis column yet (before 570): held as before, and given one to store.
const legacy = offerBand({ ...d6758, mao: 75_000, low: 65_000, high: 85_000, highSet: true });
assert.ok(legacy.highSet && legacy.released === null);
assert.deepEqual(legacy.basis, { mao: 75_000, arv: 234_987, rehab: 70_000 });
// No MAO: nothing to release to.
assert.ok(offerBand({ ...held6758, mao: null, rehab: 99_000 }).highSet);
// Rounding: COMPR's cents are not a change.
assert.ok(offerBand({ ...held6758, arv: 234_987.4 }).highSet);

assert.deepEqual(
  bandOfRow({ mao: '61181', arv: '234987', rehab: '70000', wholesale_offer: '65000', institutional_offer: '85000', offer_high_set_at: '2026-11-19T18:38:18Z', offer_hand_basis: { mao: 61181, arv: '234987', rehab: 70000 } }),
  { mao: 61_181, arv: 234_987, rehab: 70_000, low: 65_000, high: 85_000, lowSet: false, highSet: true, basis: { mao: 61_181, arv: 234_987, rehab: 70_000 } },
);

console.log('offer-band ok');
