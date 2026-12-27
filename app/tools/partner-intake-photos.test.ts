// attachSourcePhotos (lib/crm): a seller's intake and "Photos:" notes reach a
// deal only when every deal of theirs is on one house (migration 452's rule).
// 1734 Bertram showed a partner's Jotform photos of another house. No network.
import { attachSourcePhotos } from '../lib/crm';
import type { Deal, Person } from '../lib/clozr-types';

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failed++;
    console.error(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
  } else console.log(`ok   ${name}`);
}

const IMG = 'https://cdn.example.com/elm-crossing/1.jpg';
const person = (propertyId: number) => ({
  id: 's1', property: { propertyId }, intake: { photos: IMG }, notes: 'Photos: https://drive.google.com/drive/folders/abc',
}) as unknown as Person;
const deal = (id: number, propertyId: number) => ({ id: 'd' + id, personId: 's1', propertyId }) as unknown as Deal;

// Partner contact: property_id moved to their newest house (Bertram, 22281).
const partner = attachSourcePhotos([deal(6525, 22281), deal(6276, 17485)], [person(22281)], []);
eq('partner: newest house gets no intake photos', partner[0].photos ?? [], []);
eq('partner: newest house gets no notes link', partner[0].sourcePhotos ?? [], []);
eq('partner: other house gets none either', partner[1].photos ?? [], []);

// Homeowner: every deal on their one house (a re-submission included).
const owner = attachSourcePhotos([deal(1, 5), deal(2, 5)], [person(5)], []);
eq('homeowner: intake photo joins the gallery', owner[0].photos, [IMG]);
eq('homeowner: folder stays a link', owner[0].sourcePhotos, ['https://drive.google.com/drive/folders/abc']);

// The deal's own links still land whoever owns it.
const own = attachSourcePhotos([deal(6525, 22281), deal(6276, 17485)], [person(22281)], [{ deal_id: 6525, url: 'https://cdn.example.com/bertram/1.jpg' }]);
eq('partner: the deal\'s own photo still shows', own[0].photos, ['https://cdn.example.com/bertram/1.jpg']);

if (failed) {
  console.error(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nall passed');
