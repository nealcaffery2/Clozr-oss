// A submission's seller is the wholesaler's own contact: the deal team shows
// that person once, on the wholesaler's row (lib/deal-parties mergeSubmitterSeller).
// Run: npx tsx tools/deal-team-merge.test.ts
import { mergeSubmitterSeller } from '../lib/deal-parties';

function eq(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    console.error('FAIL', name, '\n got ', got, '\n want', want);
    process.exitCode = 1;
  } else console.log('ok', name);
}

const seller = { role: 'seller', seller_id: 9, name: 'Lane Avery Sf', phone: '(510) 555-6284', email: 'deals@samplehousedeals.example' };
const wholesaler = { role: 'wholesaler', vendor_id: 130841, name: null, phone: '+15105556284', email: null, is_poc: true };

const merged = mergeSubmitterSeller([seller, wholesaler]);
eq('same phone: one row', merged.length, 1);
eq('the row kept is the wholesaler', merged[0].role, 'wholesaler');
eq('it takes the person name', merged[0].name, 'Lane Avery Sf');
eq('and the email it lacked', merged[0].email, 'deals@samplehousedeals.example');

eq('same email folds too', mergeSubmitterSeller([{ ...seller, phone: null }, { ...wholesaler, phone: null, email: 'DEALS@samplehousedeals.example' }]).length, 1);
eq('a different person stays', mergeSubmitterSeller([{ ...seller, phone: '2105550000', email: null }, wholesaler]).length, 2);
eq('an owner of record never folds', mergeSubmitterSeller([{ ...seller, chain_position: 'OOR' }, wholesaler]).length, 2);
eq('a listing agent is a submitter too', mergeSubmitterSeller([seller, { ...wholesaler, role: 'listing_agent' }]).map((r) => r.role), ['listing_agent']);
eq('a name the wholesaler row has wins', mergeSubmitterSeller([seller, { ...wholesaler, name: 'Kai' }])[0].name, 'Kai');
