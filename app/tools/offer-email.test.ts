// The offer and decline emails (lib/offer-email.ts) and migration 500.
// Run with:  npx tsx tools/offer-email.test.ts
import assert from 'node:assert/strict';
import { MERGE_FIELDS } from '../lib/message-templates';
import { DECLINE_REASONS, conditionLabel, greetingAt, guessDecline, isCompanyName, offerTemplateRows } from '../lib/offer-email';
import { slopFindings } from '../supabase/functions/_shared/no-ai-slop';

// Central time: 11:59 is morning, noon is afternoon, in winter and summer.
assert.equal(greetingAt(new Date('2026-11-19T17:59:00Z')), 'Good morning');
assert.equal(greetingAt(new Date('2026-11-19T18:00:00Z')), 'Good afternoon');
assert.equal(greetingAt(new Date('2026-07-01T16:30:00Z')), 'Good morning');
assert.equal(greetingAt(new Date('2026-07-01T17:00:00Z')), 'Good afternoon');
// The contact's first name; a business gets the greeting alone.
assert.equal(greetingAt(new Date('2026-11-19T15:00:00Z'), 'James Carter'), 'Good morning James');
assert.equal(greetingAt(new Date('2026-11-19T20:00:00Z'), 'Cedarhouse Realty LLC'), 'Good afternoon');
assert.equal(greetingAt(new Date('2026-11-19T20:00:00Z'), 'Smith Properties'), 'Good afternoon');
assert.ok(!isCompanyName('Ellis Warner'));

assert.equal(conditionLabel('COMPR · condition cosmetic · ARV range $1–$2'), 'light cosmetic');
assert.equal(conditionLabel('COMPR · condition heavy_cosmetic'), 'medium rehab');
assert.equal(conditionLabel('seller says roof is new'), '');
assert.equal(conditionLabel(null), '');

assert.equal(guessDecline({ mao: null, arv: 150000, notes: null, stage: 'Underwriting' }), 'zero');
assert.equal(guessDecline({ mao: -5000, arv: 150000, notes: null, stage: null }), 'zero');
assert.equal(guessDecline({ mao: 90000, arv: 150000, notes: 'COMPR · Property is in FEMA flood zone AE', stage: null }), 'flood');
assert.equal(guessDecline({ mao: 90000, arv: 150000, notes: null, stage: 'Listed on MLS - Dead' }), 'listed');
assert.equal(guessDecline({ mao: 90000, arv: 150000, notes: null, stage: 'Offer Made' }), 'buybox');

// Every field the templates use is one the composer knows; no slop, no em dashes.
const known = new Set(MERGE_FIELDS.map((f) => f.token.slice(2, -2)));
for (const t of offerTemplateRows()) {
  for (const f of t.merge_fields) assert.ok(known.has(f), `${t.name}: unknown field ${f}`);
  assert.ok(!/—/.test(t.body_text), `${t.name}: em dash`);
  assert.deepEqual(slopFindings(t.body_text), [], `${t.name}: slop`);
}
for (const r of DECLINE_REASONS) assert.deepEqual(slopFindings(r.text), [], r.key);

// The HTML is content for the e-sign frame only: no page, card or footer of its own.
for (const t of offerTemplateRows()) {
  assert.ok(!/<html|<body|max-width:600px/i.test(t.body_html), `${t.name}: carries its own shell`);
  assert.ok(!/—/.test(t.body_html), `${t.name}: em dash in HTML`);
}

console.log('offer-email: ok');
