// The website's instant offer on a person's log, and Rose's browser call as a call row.
// Run: npx tsx tools/instant-offer.test.ts
import { flatToEnvelope } from '../supabase/functions/_shared/flat';
import { offerBadge, offerLogFromFlat, offerSellerFill, offerTitle, offerTone, readOfferBody, writeOfferBody } from '../supabase/functions/_shared/instant-offer';
import { allowedAgents, callRowFrom } from '../supabase/functions/_shared/agent-call';

let failed = 0;
const eq = (label: string, got: unknown, exp: unknown) => {
  const pass = JSON.stringify(got) === JSON.stringify(exp);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${pass ? '' : `  got ${JSON.stringify(got)} expected ${JSON.stringify(exp)}`}`);
  if (!pass) failed++;
};

const post = {
  event: 'instant_offer.log', external_id: 'yoursite:instant-offer-abc:io:offer:182000',
  phone: '(210) 555-0142', email: 'Dana@Example.com',
  stage: 'offer', offer_amount: 182000, offer_low: '$175,000', offer_high: 190000,
  role: 'Homeowner', channel: 'Voice call with Rose', property: '418 Elm St, San Antonio, TX 78201',
  answers: { 'Why selling': 'Inherited it, moving to Ohio', Condition: 'Needs a roof: leaks in two rooms', 'Lives there': 'Vacant' },
  links: { 'Offer page': 'https://yourcompany.com/offer/?t=abc', 'Compr report': 'https://underwriting.example.com/r/9', Bad: 'javascript:alert(1)' },
  conversation: [{ role: 'Rose', text: 'Hi, this is Rose.\nWhat is the address?' }, { who: 'Seller', content: '418 Elm' }],
  notes: 'Wants to close before the holidays.',
  motivation: 'Inherited it, moving to Ohio', condition: 'Needs a roof', timeline: 'ASAP', mortgage: '$40,000', asking_price: '200000',
  tags: 'Instant Offer, Instant Offer Made', conversation_id: 'conv_8201m7h8wy9me6ttm6bpmrjyzdet',
};

const env = flatToEnvelope('zapier', post, post.external_id);
if ('error' in env) { console.log('FAIL  envelope', env.error); process.exit(1); }
eq('attaches to the person, never creates one', [env.mode, env.person], ['attach', { phone: '(210) 555-0142', email: 'dana@example.com' }]);
eq('its own activity kind', env.activity?.kind, 'instant_offer');
eq('title names the number', env.activity?.title, 'Instant offer made: $182,000');
eq('tags ride along', env.lead?.tags, ['Instant Offer', 'Instant Offer Made']);
eq('due-diligence answers go to their columns', env.fill, { motivation: 'Inherited it, moving to Ohio', condition: 'Needs a roof', timeline: 'ASAP', mortgage: '$40,000', asking_price: 200000 });
eq('the call it came from', env.call, { conversation_id: 'conv_8201m7h8wy9me6ttm6bpmrjyzdet' });

const body = env.activity?.body ?? '';
eq('body reads as plain text', body.split('\n').slice(0, 4), ['Status: Offer made', 'Offer: $182,000', 'Range: $175,000 to $190,000', 'Role: Homeowner']);
const back = readOfferBody(body);
eq('status, number and range come back', [back?.status, back?.amount, back?.low, back?.high], ['Offer made', 182000, 175000, 190000]);
eq('facts come back in order', back?.facts, [['Role', 'Homeowner'], ['Came in by', 'Voice call with Rose'], ['Property', '418 Elm St, San Antonio, TX 78201']]);
eq('an answer keeps the colon inside it', back?.answers[1], ['Condition', 'Needs a roof: leaks in two rooms']);
eq('only http links are kept', back?.links.map(([l]) => l), ['Offer page', 'Compr report']);
eq('a turn is one line', back?.conversation, [{ who: 'Rose', text: 'Hi, this is Rose. What is the address?' }, { who: 'Seller', text: '418 Elm' }]);
eq('notes come back', back?.notes, 'Wants to close before the holidays.');

eq('a note is not an offer entry', readOfferBody('Called, no answer'), null);
eq('nothing to show is refused', offerLogFromFlat({ phone: '2105550142' }), null);
eq('needs someone to file it on', flatToEnvelope('zapier', { event: 'instant_offer.log', stage: 'offer' }, 'x'), { error: 'instant_offer.log needs an email or phone to match on' });

const won = offerLogFromFlat({ stage: 'accepted', offer_amount: 182000, close_date: 'December 12, 2026' })!;
eq('accepted reads as won', [offerTone(won.status), offerTitle(won)], ['won', 'Instant offer, accepted online at $182,000']);
const lost = offerLogFromFlat({ stage: 'denied', offer_amount: 182000 })!;
eq('declined reads as lost', [offerTone(lost.status), offerTitle(lost)], ['lost', 'Instant offer declined, was $182,000']);
eq('a start has no number', offerTitle(offerLogFromFlat({ stage: 'started' })!), 'Instant offer: started');
eq('answers as text lines', offerLogFromFlat({ stage: 'offer', answers: 'Why selling: Divorce\nOwes: $90,000' })?.answers, [['Why selling', 'Divorce'], ['Owes', '$90,000']]);
eq('a long talk is cut, the answers are not', readOfferBody(writeOfferBody({ ...won, answers: [['Why selling', 'Divorce']], conversation: Array.from({ length: 200 }, () => ({ who: 'Seller', text: 'x'.repeat(1200) })) }))?.answers, [['Why selling', 'Divorce']]);
eq('blank answers fill nothing', offerSellerFill({ condition: ' ', asking_price: 'not sure' }), {});

eq('header badge: the furthest it got', [offerBadge(['Website', 'Instant Offer', 'Instant Offer Made'])?.label, offerBadge(['Instant Offer Made', 'Instant Offer Accepted'])?.tone, offerBadge(['instant offer denied'])?.label, offerBadge(['Website'])], ['Instant offer', 'ok', 'Instant offer declined', null]);

// ---- call.log
eq('call.log carries the conversation', (flatToEnvelope('zapier', { event: 'call.log', conversation_id: 'conv_8201m7h8wy9me6ttm6bpmrjyzdet', phone: '2105550142' }, 'c1') as { call?: unknown }).call, { conversation_id: 'conv_8201m7h8wy9me6ttm6bpmrjyzdet' });
eq('call.log needs a conversation', flatToEnvelope('zapier', { event: 'call.log', phone: '2105550142' }, 'c2'), { error: 'call.log needs a conversation_id' });
eq('agents a key may pull', allowedAgents({ call_agent_ids: ['agent_0000000000000000000000000000', 'nope'] }), ['agent_0000000000000000000000000000']);
eq('no setting, no agents', allowedAgents({ tags: 'x' }), []);

const AGENT = 'agent_0000000000000000000000000000';
const conv = {
  agent_id: AGENT, conversation_id: 'conv_1', status: 'done',
  metadata: { start_time_unix_secs: 1794802350, call_duration_secs: 168 },
  transcript: [{ role: 'agent', message: 'Hi, this is Rose.', time_in_call_secs: 0 }, { role: 'user', message: 'I want an offer.', time_in_call_secs: 4 }],
  analysis: { call_summary_title: 'Probate sale', transcript_summary: 'The seller asked for an offer.' },
};
const who = { ws: 11, sellerId: 77, phone: '(210) 555-0142' };
const made = callRowFrom(conv, who, [AGENT]);
const row = 'row' in made ? made.row : {};
eq('filed as an inbound AI call on the seller', [row.seller_id, row.channel, row.direction, row.call_origin, row.from_phone, row.source_id], [77, 'call', 'inbound', 'ai_agent', '+12105550142', 'el:conv_1']);
eq('with the transcript and summary', [typeof row.transcript, row.summary, row.duration_s], ['string', 'Probate sale. The seller asked for an offer.', 168]);
eq('another agent is refused', callRowFrom({ ...conv, agent_id: 'agent_other00000' }, who, [AGENT]), { skip: 'not_allowed' });
eq('a call still processing waits', callRowFrom({ ...conv, status: 'processing' }, who, [AGENT]), { skip: 'not_ready' });
eq('a page that opened and left is not a call', callRowFrom({ ...conv, metadata: { ...conv.metadata, call_duration_secs: 1 } }, who, [AGENT]), { skip: 'too_short' });

if (failed) process.exit(1);
