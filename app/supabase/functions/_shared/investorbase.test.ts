// node --experimental-strip-types supabase/functions/_shared/investorbase.test.ts
import assert from 'node:assert/strict';
import { buyersFromSearch, investorBaseRequest, optionalNumber, phoneParts, searchBody, type IbPurchase } from './investorbase.ts';

const flip = (p: Partial<IbPurchase>): IbPurchase => ({
  buyer_first_name: 'John', buyer_last_name: 'Doe', buyer_entity_name: 'JD Properties LLC',
  buyer_phone_number: 8435550123, buyer_email: 'john@example.com', address: '123 Investor Way',
  miles_from_subject: 1.2, buyer_type: 'flipper',
  flip_purchase_transaction_date: '2022-12-01', flip_purchase_transaction_price: 150000,
  flip_sale_transaction_date: '2023-06-01', flip_sale_transaction_price: 250000,
  ...p,
});

assert.deepEqual(phoneParts(8435550123), { display: '(843) 555-0123', key: '8435550123' });
assert.equal(phoneParts('1-843-555-0123')?.key, '8435550123');
assert.equal(phoneParts(null), null);

const rows = buyersFromSearch([
  flip({}),
  flip({ address: '9 Oak', flip_purchase_transaction_price: 90000, miles_from_subject: 0.4 }),
  flip({
    buyer_first_name: 'Ann', buyer_last_name: 'Lee', buyer_entity_name: null, buyer_phone_number: 2105550199,
    buyer_email: 'ann@example.com', buyer_type: 'landlord', address: '5 Elm',
    rental_purchase_transaction_date: '2024-03-15', rental_purchase_transaction_price: 310000,
    flip_purchase_transaction_date: null, flip_purchase_transaction_price: null,
    flip_sale_transaction_date: null, flip_sale_transaction_price: null,
  }),
  flip({ buyer_first_name: null, buyer_last_name: null, buyer_entity_name: null, buyer_phone_number: null, buyer_email: null }),
], '133 Main St, Charleston, SC');

assert.equal(rows.length, 2, 'same phone folds, a nameless row drops');
const john = rows.find((r) => r.phoneKey === '8435550123')!;
assert.equal(john.name, 'John Doe');
assert.equal(john.company, 'JD Properties LLC');
assert.equal(john.entity_type, 'llc');
assert.equal(john.buyer_type, 'flipper');
assert.equal(john.status, 'Prospect');
assert.deepEqual(john.tags, ['investorbase', 'buyer-prospect']);
assert.ok(john.notes.includes('Found by InvestorBase near 133 Main St'));
assert.ok(john.notes.includes('123 Investor Way'));
assert.ok(john.notes.includes('9 Oak'));
assert.equal(john.criteria.price.min, Math.round(90000 * 0.7));
assert.equal(john.criteria.strategies[0], 'fix_and_flip');

const ann = rows.find((r) => r.name === 'Ann Lee')!;
assert.equal(ann.buyer_type, 'landlord');
assert.equal(ann.company, null);
assert.equal(ann.entity_type, 'individual');
assert.ok(ann.notes.includes('5 Elm'));

const body = searchBody({
  address: '133 Main St', radius_miles: 25, lookback_years: 0.5,
  buyer_types: ['flipper', 'landlord', 'builder'], property_types: ['SFR', 'nope'],
  min_purchase_price: 100000,
});
assert.equal(body.address, '133 Main St');
assert.equal(body.radius_miles, 10);
assert.equal(body.lookback_years, 0.5);
assert.equal(body.buyer_types, undefined);
assert.deepEqual(body.property_types, ['SFR']);
assert.equal(body.min_purchase_price, 100000);

const only = searchBody({ latitude: 32.7, longitude: -79.9, buyer_types: ['landlord'] });
assert.equal(only.address, undefined);
assert.equal(only.latitude, 32.7);
assert.equal(only.longitude, -79.9);
assert.deepEqual(only.buyer_types, ['landlord']);

const noPoint = searchBody({ latitude: null, longitude: null });
assert.equal('latitude' in noPoint, false);
assert.equal('longitude' in noPoint, false);
const origin = searchBody({ latitude: 0, longitude: 0 });
assert.equal(origin.latitude, 0);
assert.equal(origin.longitude, 0);

const NUMERIC = [
  'radius_miles', 'lookback_years',
  'min_bedrooms', 'max_bedrooms', 'min_bathrooms', 'max_bathrooms',
  'min_purchase_price', 'max_purchase_price',
] as const;

const open = searchBody({ address: '133 Main St' });
assert.equal(open.address, '133 Main St');
for (const key of NUMERIC) assert.equal(key in open, false, `${key} is unset`);
assert.equal('min_bedrooms' in open, false);
assert.equal('max_bedrooms' in open, false);

const cleared = searchBody({
  address: '133 Main St',
  radius_miles: null, lookback_years: null,
  min_bedrooms: null, max_bedrooms: null,
  min_bathrooms: null, max_bathrooms: null,
  min_purchase_price: null, max_purchase_price: null,
});
for (const key of NUMERIC) assert.equal(key in cleared, false, `${key} is null`);

const blank = searchBody({
  address: '133 Main St',
  min_bedrooms: '' as unknown as null,
  max_bedrooms: '' as unknown as null,
  min_bathrooms: '' as unknown as null,
  max_bathrooms: '' as unknown as null,
  min_purchase_price: '' as unknown as null,
  max_purchase_price: '' as unknown as null,
  radius_miles: '' as unknown as null,
  lookback_years: '' as unknown as null,
});
for (const key of NUMERIC) assert.equal(key in blank, false, `${key} is blank`);

const set = searchBody({
  address: '133 Main St',
  radius_miles: 3, lookback_years: 2,
  min_bedrooms: 0, max_bedrooms: 4,
  min_bathrooms: 1.5, max_bathrooms: 3,
  min_purchase_price: 80000, max_purchase_price: 250000,
});
assert.equal(set.min_bedrooms, 0);
assert.equal(set.max_bedrooms, 4);
assert.equal(set.min_bathrooms, 1.5);
assert.equal(set.max_bathrooms, 3);
assert.equal(set.min_purchase_price, 80000);
assert.equal(set.max_purchase_price, 250000);
assert.equal(set.radius_miles, 3);
assert.equal(set.lookback_years, 2);

const bathsOpen = searchBody({ address: '133 Main St' });
assert.equal('min_bathrooms' in bathsOpen, false);
assert.equal('max_bathrooms' in bathsOpen, false);
const bathsNull = searchBody({ address: '133 Main St', min_bathrooms: null, max_bathrooms: null });
assert.equal('min_bathrooms' in bathsNull, false);
assert.equal('max_bathrooms' in bathsNull, false);
const bathsBlank = searchBody({
  address: '133 Main St',
  min_bathrooms: '' as unknown as null,
  max_bathrooms: '' as unknown as null,
});
assert.equal('min_bathrooms' in bathsBlank, false);
assert.equal('max_bathrooms' in bathsBlank, false);
const bathsSet = searchBody({ address: '133 Main St', min_bathrooms: 1.5, max_bathrooms: 3 });
assert.equal(bathsSet.min_bathrooms, 1.5);
assert.equal(bathsSet.max_bathrooms, 3);
const bathsZero = searchBody({ address: '133 Main St', min_bathrooms: 0, max_bathrooms: 0 });
assert.equal(bathsZero.min_bathrooms, 0);
assert.equal(bathsZero.max_bathrooms, 0);

assert.equal(optionalNumber(null), null);
assert.equal(optionalNumber(undefined), null);
assert.equal(optionalNumber(''), null);
assert.equal(optionalNumber('  '), null);
assert.equal(optionalNumber(0), 0);
assert.equal(optionalNumber('1.5'), 1.5);

const formAny = investorBaseRequest({ address: '133 Main St' });
assert.equal(formAny.min_bedrooms, null);
assert.equal(formAny.max_bedrooms, null);
assert.equal(formAny.min_bathrooms, null);
assert.equal(formAny.max_bathrooms, null);
assert.equal(formAny.min_purchase_price, null);
assert.equal(formAny.max_purchase_price, null);
assert.equal(formAny.radius_miles, null);
assert.equal(formAny.lookback_years, null);
const formBlank = investorBaseRequest({
  address: '133 Main St',
  min_bedrooms: '', max_bedrooms: '',
  min_bathrooms: '', max_bathrooms: '',
  min_purchase_price: '', max_purchase_price: '',
});
assert.equal(formBlank.min_bedrooms, null);
assert.equal(formBlank.max_bedrooms, null);
assert.equal(formBlank.min_bathrooms, null);
assert.equal(formBlank.max_bathrooms, null);
assert.notEqual(formBlank.min_bedrooms, 0);
assert.notEqual(formBlank.min_bathrooms, 0);
const formSet = investorBaseRequest({
  address: '133 Main St',
  radius_miles: 2, lookback_years: 2,
  min_bedrooms: 3, max_bedrooms: 3,
  min_bathrooms: 2, max_bathrooms: 2,
  min_purchase_price: 120000, max_purchase_price: 400000,
});
assert.equal(formSet.min_bedrooms, 3);
assert.equal(formSet.max_bedrooms, 3);
assert.equal(formSet.min_bathrooms, 2);
assert.equal(formSet.max_bathrooms, 2);
assert.equal(formSet.min_purchase_price, 120000);
const sent = searchBody({
  address: String(formAny.address),
  min_bedrooms: formAny.min_bedrooms as number | null,
  max_bedrooms: formAny.max_bedrooms as number | null,
  min_bathrooms: formAny.min_bathrooms as number | null,
  max_bathrooms: formAny.max_bathrooms as number | null,
});
assert.equal('min_bedrooms' in sent, false);
assert.equal('max_bedrooms' in sent, false);
assert.equal('min_bathrooms' in sent, false);
assert.equal('max_bathrooms' in sent, false);

console.log('investorbase: all assertions passed');
