// Quick Add's photos link (lib/crm-write photosLinkOf): what lands on
// deals.photos_url for COMPR's first run. No network.
import { photosLinkOf } from '../lib/crm-write';

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failed++;
    console.error(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
  } else console.log(`ok   ${name}`);
}

eq('blank', photosLinkOf('  '), { value: null });
eq('missing', photosLinkOf(undefined), { value: null });
eq('one link, trimmed', photosLinkOf('  https://drive.google.com/drive/folders/abc '), { value: 'https://drive.google.com/drive/folders/abc' });
eq('two links on two lines', photosLinkOf('https://www.zillow.com/homedetails/x\nhttps://www.dropbox.com/sh/y'),
  { value: 'https://www.zillow.com/homedetails/x https://www.dropbox.com/sh/y' });
eq('not a link', photosLinkOf('drive folder').error !== undefined, true);
eq('no scheme', photosLinkOf('drive.google.com/x').error !== undefined, true);

if (failed) {
  console.error(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nall passed');
