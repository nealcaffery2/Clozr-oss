import assert from 'node:assert/strict';
import { PORTAL_LISTING_HOSTS, resolvePortalListing } from '../lib/portal-listing';

const uuid = '22222222-2222-4222-8222-222222222222';
const orchard = { name: 'Orchard', url: 'https://orchardoffers.com/properties/' + uuid };
const place = { name: 'Place', url: 'https://www.placeinstitutional.com/acquisition/property/' + uuid };
const offerpad = { name: 'Offerpad', url: 'https://buy.offerpad.com/investor-opportunities/' + uuid };
const vendor = { name: 'Partner', url: 'https://partner.example/portal' };
const tour = 'https://www.asteroom.com/pviewer?token=t';

assert.deepEqual(resolvePortalListing({
  photosUrl: ' ' + orchard.url + ' ',
  files: [{ kind: 'link', url: place.url }],
  sourceId: 'offerpad:' + uuid,
  vendor,
}), orchard, 'the saved photos URL wins');
assert.deepEqual(resolvePortalListing({
  photosUrl: tour,
  files: [{ kind: 'photo', url: orchard.url }, { kind: 'link', url: tour }, { kind: 'link', url: place.url }],
  sourceId: 'offerpad:' + uuid,
  vendor,
}), place, 'only link rows on listing hosts count');
assert.deepEqual(resolvePortalListing({ sourceId: 'orchard:' + uuid, vendor }), orchard);
assert.deepEqual(resolvePortalListing({ sourceId: 'PLACE:' + uuid.replaceAll('-', '').toUpperCase(), vendor }), place);
assert.deepEqual(resolvePortalListing({ sourceId: 'offerpad:' + uuid, vendor }), offerpad);
assert.deepEqual(resolvePortalListing({ sourceId: 'offerpad:not-a-uuid', vendor }), vendor);
assert.equal(resolvePortalListing({ sourceId: 'orchard:' + uuid + ':extra' }), null);
assert.equal(resolvePortalListing({ photosUrl: tour, files: [{ kind: 'link', url: tour }] }), null);
assert.equal(resolvePortalListing({ vendor: { ...vendor, url: tour } }), null);
assert.equal(resolvePortalListing({ vendor: { ...vendor, url: 'https://www.asteroommls.com/pviewer?token=example' } }), null);
assert.equal(resolvePortalListing({ photosUrl: 'https://orchardoffers.com.example/p' }), null);
assert.equal(resolvePortalListing({ vendor: { ...vendor, url: 'javascript:void(0)' } }), null);
assert.equal(resolvePortalListing({}), null, 'falls back to Add link');

for (const [host, name] of Object.entries(PORTAL_LISTING_HOSTS)) {
  const url = 'https://' + host + (name === 'Easy Street' ? '/home/buyer/prop/' + uuid : '/listing/' + uuid);
  assert.deepEqual(resolvePortalListing({ photosUrl: url }), { name, url });
}
const easyStreetHome = 'https://v2.easystreetoffers.com/home/buyer';
assert.equal(resolvePortalListing({ photosUrl: easyStreetHome }), null);
assert.equal(resolvePortalListing({ vendor: { name: 'Easy Street', url: easyStreetHome } }), null);
assert.equal(resolvePortalListing({ photosUrl: easyStreetHome + '/prop/' + uuid + '/extra' }), null);

console.log('Portal listing resolver checks passed.');
