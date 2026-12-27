// Sequence unifier PRs B, C and D self-check: the canonical mirror plan a
// bulk-SMS campaign (legacy_sms), a dispo blast (legacy_dispo) or a cold-email
// campaign (legacy_cold) writes must never be enrolled or sent by plan-tick, or
// the campaign goes out twice (once via its own runner, once via plan-tick).
// Run: npx tsx tools/legacy-sms.test.ts
import assert from 'node:assert';
import { LEGACY_COLD_DELIVERY, LEGACY_DISPO_DELIVERY, LEGACY_SMS_DELIVERY, isLegacyDeliveryPlan } from '../supabase/functions/_shared/legacy-sms';

// The predicate itself.
assert.equal(isLegacyDeliveryPlan({ delivery: LEGACY_SMS_DELIVERY }), true, 'sms marker matches');
assert.equal(isLegacyDeliveryPlan({ delivery: LEGACY_DISPO_DELIVERY }), true, 'dispo marker matches');
assert.equal(isLegacyDeliveryPlan({ delivery: LEGACY_COLD_DELIVERY }), true, 'cold marker matches');
assert.equal(isLegacyDeliveryPlan({ delivery: LEGACY_COLD_DELIVERY, cold_campaign_id: 7 }), true, 'marker among other keys');
assert.equal(isLegacyDeliveryPlan({}), false, 'a normal plan has no marker');
assert.equal(isLegacyDeliveryPlan({ delivery: 'something_else' }), false, 'other delivery values are not legacy');
assert.equal(isLegacyDeliveryPlan(null), false, 'null settings');
assert.equal(isLegacyDeliveryPlan('x'), false, 'non-object settings');

// The filter plan-tick's enrollAudiences applies after it reads the due
// audience plans: every legacy marker is dropped, every other one is kept.
const due = [
  { id: 1, settings: { delivery: LEGACY_SMS_DELIVERY, sms_campaign_id: 10 } }, // SMS mirror → skip
  { id: 2, settings: { stop_on_reply: true } }, // real audience sequence → enroll
  { id: 3, settings: {} }, // real → enroll
  { id: 4, settings: { delivery: LEGACY_DISPO_DELIVERY, dispo_campaign_id: 20 } }, // dispo mirror → skip
  { id: 5, settings: { delivery: LEGACY_COLD_DELIVERY, cold_campaign_id: 30 } }, // cold mirror → skip
];
const enrolled = due.filter((p) => !isLegacyDeliveryPlan(p.settings)).map((p) => p.id);
assert.deepEqual(enrolled, [2, 3], 'only non-legacy audience plans get enrolled');

console.log('legacy-sms: ok');
