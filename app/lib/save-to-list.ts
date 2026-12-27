// One "save found records to a list" landing for the find surfaces (Map Search,
// Property/Map Search). A list in CLOZR is a tag on the records, so saving
// found rows to a list means tagging the People records they land as. The
// record type (saved-views' V-B contract) picks which list set and tag writer
// to use. Both surfaces keep their own create/push; only this landing is shared.
import { tagSellers } from '@/lib/crm-write';
import type { RecordType } from '@/lib/saved-views';
import type { SmartListScreen } from '@/lib/smart-lists';

/** The smart-list screen whose lists a found record of this type can join. */
export function listScreenOf(rt: RecordType): SmartListScreen {
  if (rt === 'contact') return 'people';
  // shortcut: only contact finds (sellers -> People) save to a list today;
  // extend when deal / property-search finds get a list landing.
  throw new Error(`save-to-list: no list screen for record type ${rt}`);
}

/** Add the landed records (their People ids) to a list, by its tag. */
export function addToList(recordIds: string[], tag: string, rt: RecordType) {
  if (rt !== 'contact') throw new Error(`save-to-list: record type ${rt} has no list landing yet`);
  return tagSellers(recordIds, tag);
}
