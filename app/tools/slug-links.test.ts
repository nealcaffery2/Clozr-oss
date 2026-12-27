// Run with:  npx tsx tools/slug-links.test.ts
import {
  addressSlug, buyerPath, buyerSlug, companySlug, dealPath, disambiguate, isIdSegment, linkTo, parseSlugPath, pickBySlug, recordLinkIndex, safeSlug, slugify, submissionPath,
} from '../lib/slug-links';
import type { Buyer, Deal, Person } from '../lib/clozr-types';
import { parsePath } from '../lib/routes';
import { safeNext } from '../lib/nav-hash';

let failed = 0; let passed = 0;
const eq = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) passed++; else failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : '  → ' + JSON.stringify({ got, want })}`);
};

eq('slugify address', slugify('4106 Sample Ridge Ct'), '4106-sample-ridge-ct');
eq('slugify punctuation', slugify("  O'Brien & Sons, LLC. "), 'obrien-and-sons-llc');
eq('slugify accents', slugify('José Peña'), 'jose-pena');
eq('slugify empty', slugify(null), '');
eq('addressSlug unit', addressSlug('15654 S Sample Ave'), '15654-s-sample-ave');
eq('companySlug vendor first', companySlug('Offerpad', 'Tessa Lindqvist'), 'offerpad');
eq('companySlug falls back to seller', companySlug('', 'Tessa Lindqvist'), 'tessa-lindqvist');
eq('buyerSlug', buyerSlug('Milo Hartwell'), 'milo-hartwell');
eq('id-like slug is escaped', safeSlug('S21848'), 's21848-x');
eq('id-like d7', isIdSegment('d7490'), true);
eq('id-like word', isIdSegment('offerpad'), false);
eq('reserved word', safeSlug('TC'), 'tc-x');

// canonical links
eq('submission slug', submissionPath({ sellerId: 21848, dealId: 7490, vendor: 'Offerpad', line1: '4106 Sample Ridge Ct' }), '/app/people/offerpad/4106-sample-ridge-ct');
eq('submission no address falls back to ids', submissionPath({ sellerId: 's21848', dealId: 'd7490', vendor: 'Offerpad' }), '/app/people/s21848/d7490');
eq('submission not unique uses ids', submissionPath({ sellerId: 21848, dealId: 7490, vendor: 'Offerpad', line1: '4106 Sample Ridge Ct' }, { unique: false }), '/app/people/s21848/d7490');
eq('submission without seller is a deal', submissionPath({ sellerId: null, dealId: 7490 }), '/app/deals/d7490');
eq('submission demo base', submissionPath({ sellerId: 1, dealId: 2, vendor: 'A', line1: '1 B St' }, { base: '/demo' }), '/demo/people/a/1-b-st');
eq('deal slug', dealPath({ dealId: 7490, line1: '4106 Sample Ridge Ct', city: 'Sugar Land' }), '/app/deals/4106-sample-ridge-ct-sugar-land');
eq('deal id fallback', dealPath({ dealId: 'd7490' }), '/app/deals/d7490');
eq('deal not unique', dealPath({ dealId: 7490, line1: '4106 Sample Ridge Ct', city: 'Sugar Land' }, { unique: false }), '/app/deals/d7490');
eq('buyer slug', buyerPath({ buyerId: 'b9', name: 'Milo Hartwell' }), '/app/buyers/milo-hartwell');
eq('buyer id fallback', buyerPath({ buyerId: 9 }), '/app/buyers/b9');
eq('linkTo', linkTo('https://your-clozr-site.example.com/', '/app/people/offerpad/4106-sample-ridge-ct'), 'https://your-clozr-site.example.com/app/people/offerpad/4106-sample-ridge-ct');

// reading
eq('read submission', parseSlugPath('/app/people/offerpad/4106-sample-ridge-ct'), { kind: 'submission', company: 'offerpad', address: '4106-sample-ridge-ct' });
eq('id route is not a slug', parseSlugPath('/app/people/s21848/d7490'), null);
eq('seller sub-screen is not a slug', parseSlugPath('/app/people/s21848/deal-sheet'), null);
eq('bare seller address', parseSlugPath('/app/people/1924-needle-palm-dr'), { kind: 'person', slug: '1924-needle-palm-dr' });
eq('read vendor', parseSlugPath('/app/vendors/sample-title'), { kind: 'vendor', slug: 'sample-title' });
eq('legacy vendor id is not a slug', parseSlugPath('/app/people/v20'), null);
eq('read deal', parseSlugPath('/app/deals/4106-sample-ridge-ct-sugar-land'), { kind: 'deal', slug: '4106-sample-ridge-ct-sugar-land' });
eq('deal id is not a slug', parseSlugPath('/app/deals/d7490'), null);
eq('deal tc is not a slug', parseSlugPath('/app/deals/d7490/tc'), null);
eq('read buyer', parseSlugPath('/app/buyers/milo-hartwell'), { kind: 'buyer', slug: 'milo-hartwell' });
eq('buyer id is not a slug', parseSlugPath('/app/buyers/b9'), null);
eq('named screens are not buyers', parseSlugPath('/app/buyers'), null);

// collisions
type R = { id: string; city: string; zip: string; at: string; arch: boolean };
const a: R = { id: 'd1', city: 'Houston', zip: '77001', at: '2026-01-01', arch: false };
const b: R = { id: 'd2', city: 'Dallas', zip: '75001', at: '2026-02-01', arch: false };
const c: R = { id: 'd3', city: 'Dallas', zip: '75002', at: '2026-03-01', arch: true };
const keys = [...disambiguate([a, b], { city: (t) => t.city, zip: (t) => t.zip, id: (t) => t.id }).keys()];
eq('collision uses city', keys, ['houston', 'dallas']);
const keys2 = [...disambiguate([b, c], { city: (t) => t.city, zip: (t) => t.zip, id: (t) => t.id }).keys()];
eq('same city falls to zip', keys2, ['75001', '75002']);
const keys3 = [...disambiguate([b, { ...b, id: 'd9' }], { city: (t) => t.city, zip: (t) => t.zip, id: (t) => t.id }).keys()];
eq('identical falls to id', keys3, ['d2', 'd9']);
const p = pickBySlug([a, b, c], { archived: (t) => t.arch, created: (t) => t.at });
eq('newest active wins', p.hit?.id, 'd2');
eq('ambiguous flagged', p.ambiguous, true);
eq('archived only if nothing active', pickBySlug([c], { archived: (t) => t.arch, created: (t) => t.at }).hit?.id, 'd3');

const seller = { id: 's21848', name: 'Tessa Lindqvist', property: { addr: '4106 Sample Ridge Ct', city: 'Sugar Land', zip: '77479' } } as Person;
const baseline = { personId: seller.id, addr: '4106 Sample Ridge Ct', city: 'Sugar Land', zip: '77479', tracker: { leadSource: 'Offerpad' } };
const records = [
  { ...baseline, id: 'd7490', createdAt: '2026-12-01' },
  { ...baseline, id: 'd7400', createdAt: '2026-11-01', zip: '77478' },
  { ...baseline, id: 'd7300', createdAt: '2026-10-01', archived: true },
  { ...baseline, id: 'd1', personId: '' },
] as Deal[];
const index = recordLinkIndex({
  people: [seller], deals: records,
  buyers: [
    { id: 'b9', name: 'Milo Hartwell', createdAt: '2026-12-01' },
    { id: 'b8', name: 'Milo Hartwell', createdAt: '2026-11-01' },
  ] as Buyer[],
});
const legacySeller = parsePath('/app/people/s21848')!;
eq('legacy seller URL gains the property street', index.path(legacySeller), '/app/people/4106-sample-ridge-ct');
eq('property street opens the seller without changing the deal pin', index.resolve('/app/people/4106-sample-ridge-ct')?.hit.route, legacySeller);
const legacy = parsePath('/app/people/s21848/d7490')!;
const submission = '/app/people/offerpad/4106-sample-ridge-ct';
eq('legacy submission maps to canonical slug', index.path(legacy), submission);
eq('readable submission opens the same pin', index.resolve(submission)?.hit.route, legacy);
eq('only active duplicate submissions appear in the picker', index.resolve(submission)?.choices.map((x) => x.route.deal), ['d7490', 'd7400']);
eq('same-city submission collision uses ZIP', index.resolve(submission + '-77478')?.hit.route.deal, 'd7400');
eq('same ZIP collision falls back to the deal ID', index.resolve(submission + '-d7300')?.hit.route.deal, 'd7300');
eq('deal slug opens the deal sheet', index.resolve('/app/deals/4106-sample-ridge-ct-sugar-land')?.hit.route.screen, 'dealSheet');
eq('deal with no seller keeps its ID path', index.path({ screen: 'dealSheet', id: null, deal: 'd1' }), null);
eq('sellerless submission with an address keeps its ID path', submissionPath({ sellerId: null, dealId: 1, vendor: 'Offerpad', line1: '7 Main St' }), '/app/deals/d1');
eq('duplicate buyer has its own stable URL', index.resolve('/app/buyers/milo-hartwell-b8')?.hit.route.id, 'b8');
eq('buyer slug picks the newest active record', index.resolve('/app/buyers/milo-hartwell')?.hit.route.id, 'b9');
eq('sign-in preserves a readable record URL', safeNext(submission + '?x=1'), submission + '?x=1');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
