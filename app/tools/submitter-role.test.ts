// Whoever sends a house takes a seat on its deal team: a realtor is the
// listing agent, anyone else the wholesaler (lib/deal-parties submitterRole).
// Run: npx tsx tools/submitter-role.test.ts
import { submitterRole } from '../lib/deal-parties';

function eq(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    console.error('FAIL', name, '\n got ', got, '\n want', want);
    process.exitCode = 1;
  } else console.log('ok', name);
}

eq('Realtor is the listing agent', submitterRole('Realtor'), 'listing_agent');
eq('an agent is the listing agent', submitterRole('Real estate agent'), 'listing_agent');
eq('Wholesaler is the wholesaler', submitterRole('Wholesaler'), 'wholesaler');
eq('Institutional seller stays the wholesaler seat', submitterRole('Institutional seller'), 'wholesaler');
eq('no trade is the wholesaler', submitterRole(null), 'wholesaler');
