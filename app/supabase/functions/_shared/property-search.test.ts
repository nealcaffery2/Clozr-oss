// Property Search query building and cache keys.  Run:  deno run supabase/functions/_shared/property-search.test.ts
// (or, without Deno:  npx tsx supabase/functions/_shared/property-search.test.ts)
import { PS_PAGE_MAX, countyKey, countyOnly, isCountyOnly, withCountyTax, cacheKey, canonical, chipsFrom, countBodies, leadScore, mapDetail, mapResult, signalsOf, pageBody, parseQuery, parseSort, searchBody, type PsQuery } from './property-search.ts';

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got); const w = JSON.stringify(want);
  if (g !== w) { console.log(`FAIL  ${name}\n      got  ${g}\n      want ${w}`); failed++; }
  else console.log(`PASS  ${name}`);
}
const NOW = new Date('2026-11-14T12:00:00Z');
const q = (b: Record<string, unknown>): PsQuery => {
  const r = parseQuery(b);
  if ('error' in r) throw new Error(r.error);
  return r.query;
};
const err = (b: unknown) => { const r = parseQuery(b); return 'error' in r ? r.error : null; };

// ---- a search needs a place ----
eq('no place is refused', err({ beds_min: 3 }), 'Pick a county, city or ZIP, or draw an area on the map.');
eq('garbage body is refused', err(null), 'Pick a county, city or ZIP, or draw an area on the map.');
eq('county without a state is refused', err({ county: 'Bexar' }), 'Add the state for that county or city.');
eq('city without a state is refused', err({ city: 'San Antonio' }), 'Add the state for that county or city.');
eq('a ZIP alone is a place', err({ zip: '78210' }), null);
eq('a two-point shape is refused', err({ polygon: [[29, -98], [29.1, -98.1]] }), 'That shape is not valid. Draw it again.');
eq('a shape off the globe is refused', err({ polygon: [[29, -98], [29.1, -98.1], [129, -98]] }), 'That shape is not valid. Draw it again.');
eq('a radius with no centre is not a place', err({ radius_mi: 2 }), 'Pick a county, city or ZIP, or draw an area on the map.');

// ---- every v1 filter lands on RealEstateAPI's name ----
eq('county search', searchBody(q({ county: 'Bexar County', state: 'tx' }), NOW), { county: 'Bexar', state: 'TX' });
eq('city and one zip', searchBody(q({ city: ' San  Antonio ', state: 'TX', zip: '78210' }), NOW), { city: 'San Antonio', state: 'TX', zip: '78210' });
eq('several zips, sorted and deduped', searchBody(q({ zips: ['78212', '78210', '78212', 'abc'] }), NOW), { zip: ['78210', '78212'] });
eq('circle', searchBody(q({ lat: 29.4241234, lng: -98.4936789, radius_mi: 1.5 }), NOW), { latitude: 29.42412, longitude: -98.49368, radius: 1.5 });
eq('polygon is lat/lon pairs', searchBody(q({ polygon: [[29.4, -98.5], [29.5, -98.5], [29.5, -98.4]] }), NOW),
  { polygon: [{ lat: 29.4, lon: -98.5 }, { lat: 29.5, lon: -98.5 }, { lat: 29.5, lon: -98.4 }] });
eq('a polygon wins over a circle', Object.keys(searchBody(q({ polygon: [[29.4, -98.5], [29.5, -98.5], [29.5, -98.4]], lat: 29, lng: -98, radius_mi: 2 }), NOW)), ['polygon']);
eq('specs', searchBody(q({
  zip: '78210', property_type: 'SFR', beds_min: 3, beds_max: 4, baths_min: 2, baths_max: '', sqft_min: 1000, sqft_max: 2500,
  lot_min: 5000, lot_max: 20000, year_min: 1950, year_max: 1990,
  sale_date_min: '2010-01-01', sale_date_max: '2020-12-31', sale_price_min: 50000, sale_price_max: 250000,
}), NOW), {
  zip: '78210', property_type: 'SFR', beds_min: 3, beds_max: 4, baths_min: 2, building_size_min: 1000, building_size_max: 2500,
  lot_size_min: 5000, lot_size_max: 20000, year_built_min: 1950, year_built_max: 1990,
  last_sale_date_min: '2010-01-01', last_sale_date_max: '2020-12-31', last_sale_price_min: 50000, last_sale_price_max: 250000,
});
eq('owner and signals', searchBody(q({
  zip: '78210', owner_type: 'corporate', absentee: true, vacant: true, high_equity: true, free_clear: true, tax_delinquent: true, on_market: true, cash_buyer: true,
  equity_pct_min: 50, mortgage_min: 0, mortgage_max: 100000,
}), NOW), {
  zip: '78210', corporate_owned: true, absentee_owner: true, vacant: true, high_equity: true, free_clear: true, mls_active: true, cash_buyer: true,
  tax_delinquent_year_min: 2021, tax_delinquent_year_max: 2026, equity_percent: 50, equity_percent_operator: 'gte', mortgage_min: 0, mortgage_max: 100000,
});
eq('trust owner', searchBody(q({ zip: '78210', owner_type: 'trust' }), NOW), { zip: '78210', trust_owned: true });
eq('bad values are dropped, not sent', searchBody(q({ zip: '78210', property_type: 'CASTLE', beds_min: -1, year_min: 12, sale_date_min: '01/02/2020', owner_type: 'church', absentee: 'yes', pool: 'yes', stories_min: 0, sewage: 'Lagoon', equity_pct_min: 400 }), NOW), { zip: '78210' });
eq('one property by id ignores the filters', searchBody(q({ reapi_id: '253175355', beds_min: 3 }), NOW), { ids: [253175355] });

// ---- modes ----
eq('count bodies are count-only', countBodies(q({ zip: '78210', absentee: true }), NOW), {
  summary: { zip: '78210', absentee_owner: true, count: true, summary: true },
  tax: { zip: '78210', absentee_owner: true, count: true, tax_delinquent_year_min: 2021, tax_delinquent_year_max: 2026 },
});
eq('page 0', pageBody(q({ zip: '78210' }), null, 0, 25, NOW), { zip: '78210', size: 25, resultIndex: 0 });
eq('page 2 with a sort', pageBody(q({ zip: '78210' }), parseSort({ key: 'value', dir: 'asc' }), 2, 25, NOW), { zip: '78210', size: 25, resultIndex: 50, sort: { estimated_value: 'asc' } });
eq('page size is capped', pageBody(q({ zip: '78210' }), null, 0, 5000, NOW).size, PS_PAGE_MAX);
eq('paging depth is capped', pageBody(q({ zip: '78210' }), null, 99999, 50, NOW).resultIndex, 1950);
eq('an unknown sort is no sort', parseSort({ key: 'beds', dir: 'asc' }), null);
eq('sort defaults to descending', parseSort({ key: 'equity' }), { key: 'equity', dir: 'desc' });

// ---- cache keys ----
eq('canonical sorts keys at every depth', canonical({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } }), '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}');
const k1 = await cacheKey(pageBody(q({ zip: '78210', beds_min: 3, state: 'tx', city: 'San Antonio' }), null, 0, 25, NOW));
const k2 = await cacheKey(pageBody(q({ city: ' san  antonio'.replace('san  antonio', 'San  Antonio'), state: 'TX', beds_min: '3', zips: ['78210'] }), null, 0, 25, NOW));
eq('the same search typed two ways shares a key', k1, k2);
eq('a key is a sha-256 hex', /^[0-9a-f]{64}$/.test(k1), true);
eq('the next page is a different key', k1 === await cacheKey(pageBody(q({ zip: '78210', beds_min: 3, state: 'TX', city: 'San Antonio' }), null, 1, 25, NOW)), false);
eq('a different sort is a different key', k1 === await cacheKey(pageBody(q({ zip: '78210', beds_min: 3, state: 'TX', city: 'San Antonio' }), { key: 'value', dir: 'desc' }, 0, 25, NOW)), false);
eq('a count and a page never collide', k1 === await cacheKey(countBodies(q({ zip: '78210', beds_min: 3, state: 'TX', city: 'San Antonio' }), NOW).summary), false);

// ---- chips ----
eq('chips from a summary count', chipsFrom(
  { resultCount: 634195, summary: { absenteeOwner: 40500, vacant: 45, highEquity: 5557, freeClear: 1570, mlsActive: 18, cashBuyer: 27500 } }, { resultCount: 912 }),
  { total: 634195, absentee: 40500, vacant: 45, high_equity: 5557, free_clear: 1570, tax_delinquent: 912, on_market: 18, cash_buyers: 27500 });
eq('chips survive an empty answer', chipsFrom({}, null), { total: 0, absentee: 0, vacant: 0, high_equity: 0, free_clear: 0, tax_delinquent: 0, on_market: 0, cash_buyers: 0 });

// ---- result cards ----
const row = {
  id: '253175355', propertyId: '253175355', absenteeOwner: true, outOfStateAbsenteeOwner: true, ownerOccupied: false, corporateOwned: false, highEquity: true, vacant: false,
  address: { address: '123 RIGSBY AVE, San Antonio, Tx 78210', city: 'SAN ANTONIO', county: 'Bexar', state: 'TX', street: '123 RIGSBY AVE', zip: '78210' },
  mailAddress: { address: '9 Elm St, Dallas, Tx 75001', city: 'Dallas', state: 'TX', zip: '75001' },
  owner1FirstName: 'MARIA', owner1LastName: 'GARZA', owner2FirstName: 'JOSE', owner2LastName: 'GARZA',
  latitude: 29.4, longitude: -98.47, estimatedValue: 210000, bedrooms: 3, bathrooms: 2, squareFeet: 1400, lotSquareFeet: 0, yearBuilt: 1950,
  propertyType: 'SFR', propertyUse: 'Single Family Residence', equityPercent: 62, estimatedEquity: 130000, openMortgageBalance: 80000,
  lastSaleDate: '2011-05-02T00:00:00.000Z', lastSaleAmount: '95000', assessedValue: 180000, yearsOwned: 15,
};
const { score: cardScore, signals: cardSignals, ...card } = mapResult(row)!;
eq('a row becomes a card', card, {
  id: '253175355', apn: null, address: '123 Rigsby Ave, San Antonio, TX 78210', street: '123 Rigsby Ave', city: 'San Antonio', state: 'TX', zip: '78210', county: 'Bexar',
  lat: 29.4, lng: -98.47, value: 210000, beds: 3, baths: 2, sqft: 1400, lot_sqft: null, year_built: 1950,
  property_type: 'SFR', property_use: 'Single Family Residence', owner_name: 'Maria Garza & Jose Garza', owner_type: 'Individual',
  mailing: '9 Elm St, Dallas, Tx 75001', equity_pct: 62, est_equity: 130000, mortgage_balance: 80000,
  last_sale_date: '2011-05-02', last_sale_price: 95000, assessed_value: 180000, years_owned: 15,
  badges: ['Out of state owner', 'Owned 15+ years', 'High equity'],
});
eq('the card carries its score and why', [cardScore, cardSignals.map((x) => `${x.kind}:${x.key}:${x.points}`)], [18, ['opportunity:out_of_state:8', 'opportunity:long_hold:5', 'opportunity:equity:5']]);
eq('a company owner', mapResult({ ...row, corporateOwned: true, owner1FirstName: null, owner1LastName: 'RIGSBY HOLDINGS LLC', owner2FirstName: null, owner2LastName: null })?.owner_type, 'Company');
eq('a trust owner', mapResult({ ...row, owner1FirstName: null, owner1LastName: 'GARZA FAMILY TRUST', owner2FirstName: null, owner2LastName: null })?.owner_type, 'Trust');
eq('a row with no street is dropped', mapResult({ id: '1', address: {} }), null);
eq('a row with no id is dropped', mapResult({ address: { street: '1 A St' } }), null);

// ---- the record drawer ----
const { score: _s, signals: _g, traits: _t, sales: _l, subdivision: _d, flood_zone: _f, ...blocks } = mapDetail({
  estimatedValue: 210000, estimatedEquity: 130000, equityPercent: 62, openMortgageBalance: 80000, taxLien: true,
  ownerInfo: { owner1FullName: 'MARIA GARZA', owner2FullName: 'JOSE GARZA', companyName: null, ownershipLength: 186, ownerOccupied: false,
    mailAddress: { label: '9 Elm St, Dallas, TX 75001', street: '9 Elm St', city: 'Dallas', state: 'TX', zip: '75001' } },
  taxInfo: { year: 2025, taxAmount: '4120.55', assessedValue: 180000, assessedLandValue: 40000, assessedImprovementValue: 140000, marketValue: 205000, taxDelinquentYear: '2024' },
  lotInfo: { apn: '03456-012-0340', lotAcres: '0.17', zoning: 'R-5', legalDescription: 'NCB 3456 BLK 12 LOT 34' },
  currentMortgages: [{ amount: 96000, lenderName: 'Frost Bank', recordingDate: '2011-05-09T00:00:00.000Z', interestRate: 4.25, interestRateType: 'Fixed', loanType: 'Conventional', position: 'First' }],
  lastSale: { saleDate: '2011-05-02T00:00:00.000Z', saleAmount: 95000, buyerNames: 'Maria Garza', sellerNames: 'Ann Lee', purchaseMethod: 'Financed', documentType: 'Warranty Deed' },
});
eq('a PropertyDetail record becomes the drawer blocks', blocks, {
  apn: '03456-012-0340', lot_acres: 0.17, zoning: 'R-5', legal: 'NCB 3456 BLK 12 LOT 34',
  owner: { names: ['Maria Garza', 'Jose Garza'], company: null, mailing: '9 Elm St, Dallas, TX 75001', months_owned: 186, occupied: false },
  value: { estimated: 210000, equity: 130000, equity_pct: 62 },
  mortgage: { balance: 80000, open: [{ amount: 96000, lender: 'Frost Bank', date: '2011-05-09', rate: 4.25, rate_type: 'Fixed', loan_type: 'Conventional', position: 'First' }] },
  last_sale: { date: '2011-05-02', price: 95000, buyer: 'Maria Garza', seller: 'Ann Lee', method: 'Financed', document: 'Warranty Deed' },
  tax: { year: 2025, amount: 4120.55, assessed: 180000, assessed_land: 40000, assessed_improvement: 140000, market: 205000, delinquent_year: 2024, lien: true },
});
eq('an empty PropertyDetail record still maps', mapDetail({}).last_sale, null);
const full = mapDetail({
  ownerInfo: { ownershipLength: 240, outOfStateAbsenteeOwner: true, absenteeOwner: true }, vacant: true, preForeclosure: true, equityPercent: 71, taxInfo: { taxDelinquentYear: 2024 },
  propertyInfo: { stories: 1, pool: true, heatingType: 'Central', utilitiesSewageUsage: 'Septic' }, lotInfo: { subdivision: 'Highland Park' }, floodZone: true, floodZoneType: 'AE',
  saleHistory: [{ saleDate: '2006-03-01T00:00:00.000Z', saleAmount: 64000, buyerNames: 'Maria Garza', sellerNames: 'Ann Lee', documentType: 'Warranty Deed' }],
});
eq('the record lists characteristics that are on file', full.traits, [{ label: 'Stories', value: '1' }, { label: 'Heating', value: 'Central' }, { label: 'Pool', value: 'Yes' }, { label: 'Sewer', value: 'Septic' }]);
eq('the record keeps the sale history', full.sales, [{ date: '2006-03-01', price: 64000, buyer: 'Maria Garza', seller: 'Ann Lee', document: 'Warranty Deed' }]);
eq('the record names its subdivision and flood zone', [full.subdivision, full.flood_zone], ['Highland Park', 'AE']);

// ---- lead score: the strongest distress signal, half of each other one, plus ownership modifiers ----
const sc = (r: Record<string, unknown>) => leadScore(signalsOf(r));
eq('nothing on record scores zero', sc({}), 0);
eq('one signal is its weight', sc({ vacant: true }), 25);
eq('the wiki example: notice + vacant + out of state + equity', sc({ preForeclosure: true, vacant: true, outOfStateAbsenteeOwner: true, absenteeOwner: true, equityPercent: 60 }), 66);
eq('adding tax delinquency stacks at half', sc({ preForeclosure: true, vacant: true, outOfStateAbsenteeOwner: true, equityPercent: 60, taxLien: true }), 75);
eq('order of signals does not matter', sc({ taxLien: true, vacant: true, preForeclosure: true }), sc({ preForeclosure: true, vacant: true, taxLien: true }));
eq('out of state counts once, not as absentee too', signalsOf({ absenteeOwner: true, outOfStateAbsenteeOwner: true }).map((x) => x.key), ['out_of_state']);
eq('in-state absentee is the smaller modifier', sc({ absenteeOwner: true }), 4);
eq('absentee wins over owner occupied', signalsOf({ absenteeOwner: true, ownerOccupied: true }).map((x) => x.key), ['absentee']);
eq('a partnership is a company', mapResult({ id: '1', address: { street: '1 A St' }, owner1LastName: 'HILLTOP HOUSING LP' })?.owner_type, 'Company');
eq('context signals add nothing', sc({ ownerOccupied: true, corporateOwned: true, mlsActive: true, cashBuyer: true, freeClear: true }), 0);
eq('the score stops at 100', sc({ preForeclosure: true, death: true, vacant: true, taxLien: true, mlsFailed: true, judgment: true, outOfStateAbsenteeOwner: true, yearsOwned: 30, equityPercent: 90 }) <= 100, true);
eq('the record scores from the nested owner flags', [full.score, full.signals.map((x) => x.key)], [80, ['foreclosure', 'vacant', 'tax', 'out_of_state', 'long_hold', 'equity']]);
eq('a do-not-call flag is never a signal', signalsOf({ dnc: true, doNotCall: true, litigator: true }), []);

// ---- the wider filter set ----
eq('address and radius', searchBody(q({ address: '123 Rigsby Ave, San Antonio, TX 78210', radius_mi: 0.5 }), NOW), { address: '123 Rigsby Ave, San Antonio, TX 78210', radius: 0.5 });
eq('an address with no radius is not a place', err({ address: '123 Rigsby Ave' }), 'Pick a county, city or ZIP, or draw an area on the map.');
eq('bank owned is reo', searchBody(q({ zip: '78210', owner_type: 'bank' }), NOW), { zip: '78210', reo: true });
eq('distress and market flags', searchBody(q({ zip: '78210', pre_foreclosure: true, auction: true, death: true, inherited: true, judgment: true, mls_cancelled: true, price_reduced: true, out_of_state_owner: true }), NOW),
  { zip: '78210', out_of_state_owner: true, pre_foreclosure: true, auction: true, death: true, inherited: true, judgment: true, mls_cancelled: true, price_reduced: true });
eq('features', searchBody(q({ zip: '78210', hoa: true, pool: true, garage: true, basement: true, stories_min: 1, stories_max: 2, units_min: 2, units_max: 4 }), NOW),
  { zip: '78210', hoa: true, pool: true, garage: true, basement: true, stories_min: 1, stories_max: 2, units_min: 2, units_max: 4 });
eq('mortgage', searchBody(q({ zip: '78210', open_loans_min: 1, open_loans_max: 2, payment_min: 500, payment_max: 2500, adjustable_rate: true, assumable: true, private_lender: true }), NOW),
  { zip: '78210', adjustable_rate: true, assumable: true, private_lender: true, open_mortgages_min: 1, open_mortgages_max: 2, estimated_mortgage_payment_min: 500, estimated_mortgage_payment_max: 2500 });
eq('details', searchBody(q({ zip: '78210', flood_zone: true, sewage: 'Septic', water_source: 'Well', building_condition: 'POOR', value_min: 50000, value_max: 250000, years_owned_min: 15 }), NOW),
  { zip: '78210', flood_zone: true, value_min: 50000, value_max: 250000, years_owned_min: 15, sewage: 'Septic', water_source: 'Well', building_condition: 'POOR' });

// County tax records. Address and account matching is SQL (migration 491, checked there).
eq('county key drops "County"', [countyKey('Harris County'), countyKey('harris'), countyKey('Fort Bend')], ['HARRIS', 'HARRIS', 'FORT BEND']);
const plain = mapResult({ id: '9', address: { street: '747 W Sample Rd', zip: '77091' }, vacant: true })!;
const taxed = withCountyTax(plain, { status: 'SALE 1', sale_date: '2026-12-01', amount_due: 35587.17 });
eq('a county row adds the tax signal at half behind vacant', [plain.score, taxed.score, taxed.badges], [25, 34, ['Vacant', 'Tax sale scheduled']]);
eq('the reason carries the sale date and amount', taxed.signals.at(-1)?.reason, 'On the county tax sale list for 2026-12-01 with $35,587 owed.');
eq('a county row replaces the API tax signal, not doubles it', withCountyTax(mapResult({ id: '9', address: { street: '1 A St' }, taxLien: true })!, { status: null, sale_date: null, amount_due: null }).signals.map((x) => x.label), ['Tax sale scheduled']);
const lone = countyOnly({ source: 'harris_tx_tax_sale', account: '0670490060001', street: '747 W SAMPLE RD', city: 'HOUSTON', state: 'TX', county: 'HARRIS', zip: '77091-2438', status: 'SALE 1', sale_date: '2026-12-01', amount_due: 35587.17, adjudged_value: 658287 });
eq('a house RealEstateAPI cannot find still gets a card', [lone.id, isCountyOnly(lone.id), lone.address, lone.value, lone.score, lone.badges], ['county:harris_tx_tax_sale:0670490060001', true, '747 W Sample Rd, Houston, TX 77091', 658287, 18, ['Tax sale scheduled']]);
eq('an API record is not county only', isCountyOnly('253175355'), false);
eq('the parcel number rides on the card', mapResult({ id: '9', apn: '067-049-006-0001', address: { street: '1 A St' } })?.apn, '067-049-006-0001');

if (failed) { console.log(`\n${failed} failed`); throw new Error(`${failed} property-search tests failed`); }
console.log('\nall property-search tests passed');
