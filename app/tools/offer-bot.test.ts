// Offer Bot rules.  Run:  npx tsx tools/offer-bot.test.ts
import assert from 'node:assert/strict';
import * as pdfLib from 'pdf-lib';
import { capFor, DAILY_CAP, emailFields, fillFields, filterCount, fromReapi, matchesFilters, milesBetween, offerVars, overCap, parseListings, pctOfList, reapiBody, renderOfferEmail, skipReason, stampRoles } from '../supabase/functions/_shared/offer-bot';
import { fillOfferPdf } from '../supabase/functions/_shared/offer-pdf';
import type { FieldDef } from '../supabase/functions/_shared/pdf-fields';

const listing = { address: '912 Sample Oak Rd', city: 'San Antonio', state: 'TX', zip: '78201', list_price: 240000, days_on_market: 41, agent_name: 'Dana Agent', agent_email: 'dana@example.com', offer_price: 185000, legal_description: 'LOT 4 BLK 2' };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const profile = { buyer_entity: 'Acme Homes Holdings LLC', default_emd: 2500, signature_name: 'Sam Carter', initials: 'TR', signature_png: PNG, initials_png: PNG };
const company = { name: 'Acme Homes', legal: 'Acme Homes LLC' };

// Skip rules: no price, no agent email, a bad email.
assert.equal(skipReason(listing), null);
assert.equal(skipReason({ ...listing, offer_price: null }), 'no_price');
assert.equal(skipReason({ ...listing, offer_price: 0 }), 'no_price');
assert.equal(skipReason({ ...listing, agent_email: null }), 'no_email');
assert.equal(skipReason({ ...listing, agent_email: 'dana at example' }), 'no_email');
assert.equal(skipReason({ offer_price: null, agent_email: null }), 'no_price');

// Daily cap: the send that would be number cap+1 is refused, the cap-th goes.
assert.equal(capFor(null), DAILY_CAP);
assert.equal(capFor({ offer_bot: { daily_cap: 10 } }), 10);
assert.equal(capFor({ offer_bot: { daily_cap: 'lots' } }), DAILY_CAP);
assert.equal(overCap(DAILY_CAP, DAILY_CAP), false);
assert.equal(overCap(DAILY_CAP + 1, DAILY_CAP), true);
assert.equal(overCap(1, 0), true);

// Merge fields: listing keys, and the contract keys an existing PSA uses.
const vars = offerVars(listing, profile, company, '2026-11-14');
assert.equal(vars['listing.address'].value, '912 Sample Oak Rd, San Antonio, TX 78201');
assert.equal(vars['property.address'].value, '912 Sample Oak Rd, San Antonio, TX 78201');
assert.equal(vars['offer.amount'].value, 185000);
assert.equal(vars['deal.purchase_price'].value, 185000);
assert.equal(vars['offer.emd'].value, 2500);
assert.equal(vars['offer.buyer_entity'].value, 'Acme Homes Holdings LLC');
assert.equal(vars['buyer.entity'].value, 'Acme Homes Holdings LLC');
assert.equal(vars['listing.legal_description'].value, 'LOT 4 BLK 2');
// What the editor's auto-detect binds on a contract resolves for an offer too.
assert.equal(vars['property.legal_description'].value, 'LOT 4 BLK 2');
assert.equal(vars['deal.inhouse_emd'].value, 2500);
assert.equal(vars['company.entity'].value, 'Acme Homes Holdings LLC');
// The buyer's printed name is the entity; the offer is dated today; standing terms print when the profile has them.
assert.equal(vars['company.signer'].value, 'Acme Homes Holdings LLC');
assert.equal(vars['deal.contract_date'].value, '2026-11-14');
assert.equal(vars['deal.special_terms'].value, null);
assert.equal(offerVars(listing, { ...profile, special_terms: ' $500 TC fee ' }, company, '2026-11-14')['deal.special_terms'].value, '$500 TC fee');
assert.equal(offerVars(listing, { ...profile, buyer_entity: ' ' }, company, '2026-11-14')['offer.buyer_entity'].value, 'Acme Homes LLC');

const box = { page: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.04 };
const fields: FieldDef[] = [
  { ...box, role: 'buyer', type: 'currency', variable_key: 'offer.amount' },
  { ...box, y: 0.2, role: 'buyer', type: 'text', variable_key: 'listing.address' },
  { ...box, y: 0.3, role: 'buyer', type: 'signature' },
  { ...box, y: 0.4, role: 'buyer', type: 'initials' },
  { ...box, y: 0.5, role: 'buyer', type: 'date_signed' },
  { ...box, y: 0.6, role: 'seller', type: 'signature' },
  { ...box, y: 0.7, role: 'seller', type: 'date_signed' },
  { ...box, y: 0.8, role: 'buyer', type: 'text', variable_key: 'listing.mls_number', default_value: 'n/a' },
];
const roles = [{ role: 'buyer', party: 'buyer' }, { role: 'seller', party: 'seller' }];
const filled = fillFields(fields, roles, vars, profile, '2026-11-14');
assert.deepEqual(filled.map((f) => f.value), ['185000', '912 Sample Oak Rd, San Antonio, TX 78201', PNG, PNG, '2026-11-14', null, null, 'n/a']);
// A one-role template is ours to sign; a seller-only pair is not.
assert.deepEqual([...stampRoles([{ role: 'signer', party: null }])], ['signer']);
// An assignment has us as assignor and the end buyer as assignee: we sign ours only.
assert.deepEqual([...stampRoles([{ role: 'assignor', party: 'company' }, { role: 'assignee', party: 'buyer' }])], ['assignor']);
assert.deepEqual([...stampRoles([{ role: 'seller', party: 'seller' }, { role: 'buyer', party: 'buyer' }])], ['buyer']);
assert.deepEqual([...stampRoles([{ role: 'a', party: 'seller' }, { role: 'b', party: 'seller2' }])], []);
assert.equal(fillFields(fields, roles, vars, { ...profile, signature_png: null }, '2026-11-14')[2].value, null);

// Cover email: tags fill, HTML values are escaped, an unknown tag stays visible.
const ef = emailFields({ ...listing, agent_name: 'Dana <b>Agent</b>' }, profile, { name: 'Sam Carter', email: 'rep@example.com' }, company);
const mail = renderOfferEmail({ subject: 'Offer on {{address}}:\n{{offer}}', body_html: '<p>Hi {{first_name}}, {name} {{offer}} vs {{asking_price}} {{nope}}</p>', body_text: 'Hi {{first_name}}' }, ef);
assert.equal(mail.subject, 'Offer on 912 Sample Oak Rd: $185,000');
assert.equal(mail.html, '<p>Hi Dana, Dana &lt;b&gt;Agent&lt;/b&gt; $185,000 vs $240,000 {{nope}}</p>');
assert.equal(mail.text, 'Hi Dana');
assert.equal(ef.earnest_money, '$2,500');

// Paste and CSV.
const csv = parseListings('Property Address,City,State,Zip,List Price,DOM,Agent Name,Agent Email,Offer\n"12 Oak St, Unit 2",Austin,TX,78701,"$310,000",12,Sam Lee,sam@example.com,250000\n,Austin,TX,,,,,,\n9 Elm,Waco,TX,76701,90000,3,No Mail,not-an-email,');
assert.equal(csv.rows.length, 2);
assert.equal(csv.skipped, 1);
assert.deepEqual({ ...csv.rows[0] }, { source: 'csv', address: '12 Oak St, Unit 2', city: 'Austin', state: 'TX', zip: '78701', list_price: 310000, days_on_market: 12, agent_name: 'Sam Lee', agent_email: 'sam@example.com', offer_price: 250000 });
assert.equal(csv.rows[1].agent_email, null);
const paste = parseListings('44 Pine Rd, Dallas TX 75001, kim@example.com\n7 Birch Ln', 'manual');
assert.deepEqual(paste.rows.map((r) => [r.address, r.agent_email ?? null, r.source]), [['44 Pine Rd, Dallas TX 75001', 'kim@example.com', 'manual'], ['7 Birch Ln', null, 'manual']]);

// The feed adapter's mapping.
assert.deepEqual(fromReapi({ listingId: 'L1', listing: { address: { unparsedAddress: '5 Main St', city: 'Katy', stateOrProvince: 'TX', zipCode: '77449' }, leadTypes: { mlsListingPrice: 199000, mlsDaysOnMarket: 8 }, listingAgent: { fullName: 'A Gent', email: 'a@example.com', phone: '5551234567' } } }),
  { source: 'realestateapi', source_id: 'L1', address: '5 Main St', city: 'Katy', state: 'TX', zip: '77449', list_price: 199000, days_on_market: 8, mls_number: null, agent_name: 'A Gent', agent_email: 'a@example.com', agent_phone: '5551234567',
    brokerage: null, listing_status: 'active', beds: null, baths: null, sqft: null, property_type: null, photo_url: null, lat: null, lng: null });
assert.equal(fromReapi({ listing: {} }), null);
const rich = fromReapi({ listingId: 'L2', listing: { address: { unparsedAddress: '9 Elm St' }, listingOffice: { name: 'Elm Realty' }, standardStatus: 'Pending', bedroomsTotal: 3, bathroomsTotal: '2', livingArea: 1400, propertyType: 'Single family', coordinates: { latitude: 29.5, longitude: -98.4 } } })!;
assert.deepEqual([rich.brokerage, rich.listing_status, rich.beds, rich.baths, rich.sqft, rich.lat, rich.lng], ['Elm Realty', 'pending', 3, 2, 1400, 29.5, -98.4]);

// Listing Search filters.
const home = { ...listing, listing_status: 'active', beds: 3, baths: 2, property_type: 'Single family', lat: 29.4889, lng: -98.4561 };
assert.equal(matchesFilters(home, {}), true);
assert.equal(matchesFilters(home, { status: 'pending' }), false);
assert.equal(matchesFilters(home, { city: 'san ant', state: 'tx', zip: '782' }), true);
assert.equal(matchesFilters(home, { state: 'OK' }), false);
assert.equal(matchesFilters(home, { dom_min: 30, dom_max: 60, price_min: 200000, price_max: 250000, beds_min: 3, baths_min: 2, property_type: 'single' }), true);
assert.equal(matchesFilters(home, { dom_max: 40 }), false);
assert.equal(matchesFilters(home, { beds_min: 4 }), false);
assert.equal(matchesFilters({ ...home, list_price: null }, { price_max: 250000 }), false, 'a row with no price does not pass a price filter');
const downtown = { lat: 29.4252, lng: -98.4946 };
assert.ok(Math.abs(milesBetween(downtown, home) - 4.97) < 0.2);
assert.equal(matchesFilters(home, { center: downtown, radius_mi: 10 }), true);
assert.equal(matchesFilters(home, { center: downtown, radius_mi: 2 }), false);
assert.equal(matchesFilters({ ...home, lat: null }, { center: downtown, radius_mi: 10 }), false);
assert.equal(filterCount({ status: '', city: 'x', dom_min: 0, price_max: 5, center: downtown, radius_mi: 5 }), 3);

// The same filters as the feed's request.
assert.equal(reapiBody({ city: 'Austin' }), null, 'a city needs its state');
assert.deepEqual(reapiBody({ zip: '78209', status: 'active', dom_min: 30, price_max: 250000, beds_min: 3 }), { zip: '78209', active: true, latest_only: true, days_on_market_min: 30, listing_price_max: 250000, bedrooms_min: 3, size: 50 });
assert.deepEqual(reapiBody({ center: downtown, radius_mi: 500, status: 'pending', limit: 999 }), { latitude: 29.4252, longitude: -98.4946, radius: 100, pending: true, size: 100 });

// Percent of list, to the nearest $500.
assert.equal(pctOfList(245000, 80), 196000);
assert.equal(pctOfList(189900, 72.5), 137500);
assert.equal(pctOfList(null, 80), null);
assert.equal(pctOfList(245000, 0), null);
assert.equal(pctOfList(245000, 400), null);

// The PDF itself: values land on the page, the seller's boxes stay empty.
(async () => {
  const blank = await pdfLib.PDFDocument.create();
  blank.addPage([612, 792]);
  const out = await fillOfferPdf(pdfLib, await blank.save(), filled);
  const doc = await pdfLib.PDFDocument.load(out);
  assert.equal(doc.getPageCount(), 1);
  const images = [...doc.context.enumerateIndirectObjects()].filter(([, o]) => o instanceof pdfLib.PDFRawStream && o.dict.get(pdfLib.PDFName.of('Subtype')) === pdfLib.PDFName.of('Image'));
  assert.equal(images.length, 2, 'one PNG (and its alpha mask) shared by signature and initials; the seller gets none');
  const empty = await fillOfferPdf(pdfLib, await blank.save(), filled.map((f) => ({ ...f, value: null })));
  assert.ok(out.length > empty.length + 100, 'filled PDF carries the drawn values');
  console.log('offer-bot: ok');
})();
