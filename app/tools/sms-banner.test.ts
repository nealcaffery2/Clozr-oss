// The new-text banner's rules (lib/sms-banner.ts). Run: npx tsx tools/sms-banner.test.ts
import assert from 'node:assert/strict';
import { BANNER_MAX, BANNER_MS, STAY_MS, bannerCandidates, dealCardCandidates, nextExpiry, reminderDay, senderOf, sheetsToPop, showing } from '../lib/sms-banner';

const NOW = 1_000_000;
const n = (id: string, over: Record<string, unknown> = {}) => ({
  id, cat: 'inbound_sms', unread: true, text: 'New text from Maria Garza — can you call me after 5',
  link: { screen: 'person', id: 's12' }, arrivedAt: NOW - 1000, who: 'Maria Garza', preview: 'can you call me after 5', ...over,
});
type Opts = { read?: Record<string, boolean>; muted?: Record<string, boolean>; viewing?: { screen: string; id: string } | null; now?: number; hidden?: Set<string> };
/** What is on screen: the candidates, then the clock and the ones swiped away. */
const run = (list: ReturnType<typeof n>[], o: Opts = {}) =>
  showing(bannerCandidates(list, { read: o.read ?? {}, muted: o.muted ?? {}, viewing: o.viewing ?? null }), o.now ?? NOW, o.hidden ?? new Set());

// The name alone, and the title as the fallback.
assert.equal(senderOf('New text from Maria Garza'), 'Maria Garza');
assert.equal(senderOf('New text from +12105550100'), '+12105550100');
assert.equal(senderOf(''), 'New text');

// A text that came in live shows who and what.
assert.deepEqual(run([n('n1')]).map(({ id, who, preview }) => ({ id, who, preview })), [{ id: 'n1', who: 'Maria Garza', preview: 'can you call me after 5' }]);

// The unread ones already there on a reload have no arrival time: the bell holds them, no banner.
assert.equal(run([n('n1', { arrivedAt: undefined })]).length, 0);

// It leaves on its own, and a read one never shows.
assert.equal(run([n('n1', { arrivedAt: NOW - BANNER_MS })]).length, 0);
assert.equal(run([n('n1', { arrivedAt: NOW - BANNER_MS + 1 })]).length, 1);
assert.equal(run([n('n1')], { hidden: new Set(['n1']) }).length, 0, 'closed by hand');
assert.equal(nextExpiry([{ id: 'a', arrivedAt: NOW - 1000 }, { id: 'b', arrivedAt: NOW - 3000 }], NOW), BANNER_MS - 3000);
assert.equal(nextExpiry([{ id: 'a', arrivedAt: NOW - BANNER_MS - 5 }], NOW), null);

// One the rep was pointing at when its time ran out stays a moment after they let go; the others do not.
const old = [{ id: 'a', arrivedAt: NOW - BANNER_MS - 4000 }, { id: 'b', arrivedAt: NOW - BANNER_MS - 4000 }];
const stay = { ids: new Set(['a']), until: NOW + STAY_MS };
assert.deepEqual(showing(old, NOW, new Set(), stay).map((b) => b.id), ['a']);
assert.equal(nextExpiry(old, NOW, stay), STAY_MS);
assert.equal(showing(old, NOW + STAY_MS, new Set(), stay).length, 0);
assert.equal(run([n('n1')], { read: { n1: true } }).length, 0);
assert.equal(run([n('n1', { unread: false })]).length, 0);

// Muting texts in the bell quiets the banner too, under either name the category goes by.
assert.equal(run([n('n1')], { muted: { SMS: true } }).length, 0);
assert.equal(run([n('n1')], { muted: { inbound_sms: true } }).length, 0);
assert.equal(run([n('n1')], { muted: { Call: true } }).length, 1);

// Only texts: a mention or a missed call has its own place.
assert.equal(run([n('n1', { cat: 'Mention' })]).length, 0);

// The thread already open on screen does not announce itself; another person's text still does.
assert.equal(run([n('n1')], { viewing: { screen: 'person', id: 's12' } }).length, 0);
assert.equal(run([n('n1')], { viewing: { screen: 'person', id: 's99' } }).length, 1);
assert.equal(run([n('n1')], { viewing: { screen: 'buyer', id: 's12' } }).length, 1);

// Newest first, three at most.
const many = [1, 2, 3, 4, 5].map((i) => n('n' + i, { arrivedAt: NOW - i * 100 }));
assert.deepEqual(run(many).map((b) => b.id), ['n1', 'n2', 'n3']);
assert.equal(BANNER_MAX, 3);

// A picture message with no words still says something, and a row with no name falls back to its title.
assert.equal(run([n('n1', { preview: '  ' })])[0].preview, 'Sent a message with no text');
assert.equal(run([n('n1', { who: undefined })])[0].who, 'Maria Garza');

// Deal news pops the same way: live, unread, a deal category, not muted. Title and body split on the dash.
const deal = (id: string, over: Record<string, unknown> = {}) => n(id, { cat: 'Offer', text: 'Offer accepted — 910 Cedar Way at $185,000', ...over });
const cards = dealCardCandidates([deal('d1'), deal('d2', { arrivedAt: undefined }), deal('d3', { cat: 'inbound_sms' }), deal('d4', { unread: false })], { read: {}, muted: {} });
assert.deepEqual(cards.map((c) => [c.id, c.kicker, c.who, c.preview]), [['d1', 'Offer', 'Offer accepted', '910 Cedar Way at $185,000']]);
assert.equal(dealCardCandidates([deal('d1')], { read: {}, muted: { Offer: true } }).length, 0, 'a muted category stays quiet');
assert.equal(dealCardCandidates([deal('d1')], { read: { d1: true }, muted: {} }).length, 0, 'read in the bell: no card');

// Deal sheet reminders pop once a day: not again on a reload, not for one that moves up later that day, again the next day.
const gaps = [{ id: 'gap-Acquisitions-12:2026-12-15' }, { id: 'gap-Dispositions-9:2026-12-15' }];
assert.equal(reminderDay(gaps[0].id), '2026-12-15');
assert.equal(sheetsToPop(gaps, null).length, 2, 'first sight today');
assert.equal(sheetsToPop(gaps, '2026-12-15').length, 0, 'a reload the same day');
assert.equal(sheetsToPop([{ id: 'gap-Coordination-4:2026-12-15' }], '2026-12-15').length, 0, 'one that moved up later that day');
assert.equal(sheetsToPop([{ id: 'gap-Acquisitions-12:2026-12-16' }], '2026-12-15').length, 1, 'the next day');

console.log('sms-banner ok');
