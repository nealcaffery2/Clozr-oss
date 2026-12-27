// npx tsx tools/deal-email-contacts.test.ts
// The deal team's addresses offered on an email's To line: a wholesaler added
// by company alone still brings its vendor record's address.
import assert from 'node:assert/strict';
import { dealEmailContacts, dealLeadContact } from '../lib/deal-parties';

const vendors = [{ id: 7, email: 'MaplegroveEstatesLLC@gmail.com', contact_name: 'Owen Maplegrove', business_name: 'Maplegrove Estates LLC' }];

// Party with no email: the vendor's fills it, named by the vendor contact.
assert.deepEqual(
  dealEmailContacts([{ role: 'wholesaler', name: null, company: 'maplegrove estates llc', email: null, vendor_id: 7 }], vendors),
  [{ email: 'maplegroveestatesllc@gmail.com', name: 'Owen Maplegrove', role: 'wholesaler' }],
);

// A different address on the party is offered too, after the vendor's; duplicates collapse.
assert.deepEqual(
  dealEmailContacts([
    { role: 'wholesaler', name: null, company: 'Maplegrove Estates LLC', email: 'aplegroveestatesllc@gmail.com', vendor_id: 7 },
    { role: 'title', name: 'Evan', company: 'Sample Title', email: 'MAPLEGROVEESTATESLLC@gmail.com', vendor_id: null },
    { role: 'buyer', name: 'No mail', company: null, email: '—', vendor_id: null },
  ], vendors).map((c) => c.email),
  ['maplegroveestatesllc@gmail.com', 'aplegroveestatesllc@gmail.com'],
);

// Who the record's text and email start on: the starred point of contact, else Orchard's listing agent.
const row = (role: 'wholesaler' | 'listing_agent' | 'title', name: string, email: string | null, phone: string | null, is_poc = false) =>
  ({ role, name, company: null, email, phone, vendor_id: null, is_poc });
const orchardDeal = [row('wholesaler', 'Christine', 'christine@orchard.example', null), row('listing_agent', 'Lee Agent', 'Lee@Realty.example', '210-555-0101')];
assert.deepEqual(dealLeadContact(orchardDeal, [], true), { name: 'Lee Agent', email: 'lee@realty.example', phone: '210-555-0101' });
// Not Orchard: nobody starred, so the record's own contact stays.
assert.equal(dealLeadContact(orchardDeal, [], false), null);
// A listing agent with no address cannot take an email.
assert.equal(dealLeadContact([row('listing_agent', 'No Mail', null, null)], [], true), null);
// The starred one wins over the listing agent, Orchard or not.
const starred = [...orchardDeal, row('title', 'Evan', 'evan@title.example', '210-555-0199', true)];
assert.equal(dealLeadContact(starred, [], true)?.name, 'Evan');
assert.equal(dealLeadContact(starred, [], false)?.email, 'evan@title.example');
// A starred vendor with nothing on the party row brings the vendor record's.
assert.deepEqual(
  dealLeadContact([{ role: 'wholesaler', name: null, company: null, email: null, phone: null, vendor_id: 7, is_poc: true }], [{ ...vendors[0], phone: '555-0100' }], false),
  { name: 'Owen Maplegrove', email: 'maplegroveestatesllc@gmail.com', phone: '555-0100' },
);

console.log('deal-email-contacts ok');
