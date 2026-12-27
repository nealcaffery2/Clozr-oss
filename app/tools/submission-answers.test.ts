// The record's Submissions tab: a ledger row as a card. Run: npx tsx tools/submission-answers.test.ts
import { answersOf, questionLabel, submissionOf, submissionsOf, type SubmissionEvent } from '../lib/submission-answers';

let failed = 0;
const eq = (label: string, got: unknown, exp: unknown) => {
  const pass = JSON.stringify(got) === JSON.stringify(exp);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${pass ? '' : `  got ${JSON.stringify(got)} expected ${JSON.stringify(exp)}`}`);
  if (!pass) failed++;
};

eq('snake case label', questionLabel('asking_price'), 'Asking price');
eq('camel case label', questionLabel('sellerName'), 'Seller name');
eq('acronyms stay upper', questionLabel('arv'), 'ARV');
eq('acronym inside a label', questionLabel('compr_report_url'), 'Compr report URL');

const jot: SubmissionEvent = {
  id: 1, source: 'jotform', event_type: 'wholesaler.create', occurred_at: '2026-11-02T15:00:00Z', received_at: '2026-11-02T15:00:05Z',
  payload: {
    source: 'jotform', source_id: '77', type: 'wholesaler.create', mode: 'wholesaler',
    person: { name: 'Dana Cole' }, intake: { garage: '2 car' },
    raw: {
      event: 'wholesaler.create', external_id: '77', occurred_at: '2026-11-02T15:00:00Z', lead_source: 'Jotform: Deal Submit',
      name: 'Dana Cole', asking_price: 185000, occupancy: '', arv: null, tags: ['deal-submit', 'tx'],
      notes: 'Roof age: 4 years\nHOA: none',
    },
  },
};
const card = submissionOf(jot);
eq('date is the sender\'s own time', card.at, '2026-11-02T15:00:00Z');
eq('source label', card.source, 'Jotform');
eq('form name from the lead source', card.form, 'Jotform: Deal Submit');
eq('every answered question, blanks and envelope keys left out', card.answers, [
  { q: 'External ID', a: '77' },
  { q: 'Lead source', a: 'Jotform: Deal Submit' },
  { q: 'Name', a: 'Dana Cole' },
  { q: 'Asking price', a: '185000' },
  { q: 'Tags', a: 'deal-submit, tx' },
  { q: 'Notes', a: 'Roof age: 4 years\nHOA: none' },
]);

// No raw body (a Compr sign-up): the envelope's own sections are the answers.
const compr: SubmissionEvent = {
  id: 2, source: 'compr_free_report', event_type: 'buyer.free_report', occurred_at: null, received_at: '2026-11-10T09:00:00Z',
  payload: { source: 'compr_free_report', source_id: 'x', type: 'buyer.free_report', mode: 'buyer', buyer: { name: 'Lee Park', email: 'lee@example.com', phone: null, tags: ['free-report'] } },
};
const c2 = submissionOf(compr);
eq('falls back to when it arrived', c2.at, '2026-11-10T09:00:00Z');
eq('source with underscores', c2.source, 'Compr free report');
eq('form falls back to the kind of post', c2.form, 'Buyer free report');
eq('nested sections are labelled by path', c2.answers, [
  { q: 'Buyer: Name', a: 'Lee Park' },
  { q: 'Buyer: Email', a: 'lee@example.com' },
  { q: 'Buyer: Tags', a: 'free-report' },
]);

// Nested answers, a list of objects and a yes/no.
const nested = submissionOf({
  id: 3, source: 'zapier', event_type: 'instant_offer.log', occurred_at: null, received_at: '2026-11-01T00:00:00Z',
  payload: { activity: { title: 'Instant offer' }, raw: { answers: { condition: 'Fair' }, qualified: false, conversation: [{ role: 'seller', text: 'Hi' }] } },
});
eq('form from the activity title', nested.form, 'Instant offer');
eq('objects, lists and booleans', nested.answers, [
  { q: 'Answers: Condition', a: 'Fair' },
  { q: 'Qualified', a: 'No' },
  { q: 'Conversation 1: Role', a: 'seller' },
  { q: 'Conversation 1: Text', a: 'Hi' },
]);

eq('the answers saved on a seller', answersOf({ entity: 'Cole Family Trust', mls: 'No', arv: 210000, lease_end: null }), [
  { q: 'Entity', a: 'Cole Family Trust' }, { q: 'MLS', a: 'No' }, { q: 'ARV', a: '210000' },
]);
eq('no saved answers', answersOf(null), []);
eq('a payload that is not an object gives an empty card', submissionOf({ ...compr, payload: null }).answers, []);
eq('newest first', submissionsOf([jot, compr, { ...compr, id: 9, received_at: '2026-10-01T00:00:00Z' }]).map((s) => s.id), [2, 1, 9]);

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
