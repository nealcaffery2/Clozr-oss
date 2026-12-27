// Address words in two spellings (USPS long and short). Pure; both search
// engines (lib/command.ts, lib/list-search.ts) read it.

/**
 * Street suffixes, directions and units, long form to USPS short form. A
 * query word in either form also matches the other as a whole word, so
 * "11915 mesa verde street" finds 11915 MESA VERDE ST and "whitehall rd"
 * finds 3240 Sage Hill Road.
 */
const ADDR_WORDS: [string, string][] = [
  ['street', 'st'], ['avenue', 'ave'], ['road', 'rd'], ['drive', 'dr'], ['lane', 'ln'], ['boulevard', 'blvd'],
  ['court', 'ct'], ['circle', 'cir'], ['place', 'pl'], ['parkway', 'pkwy'], ['highway', 'hwy'], ['trail', 'trl'],
  ['terrace', 'ter'], ['square', 'sq'], ['crossing', 'xing'], ['cove', 'cv'], ['point', 'pt'], ['creek', 'crk'],
  ['heights', 'hts'], ['estates', 'est'], ['expressway', 'expy'], ['freeway', 'fwy'], ['mount', 'mt'], ['fort', 'ft'],
  ['north', 'n'], ['south', 's'], ['east', 'e'], ['west', 'w'],
  ['northeast', 'ne'], ['northwest', 'nw'], ['southeast', 'se'], ['southwest', 'sw'],
  ['apartment', 'apt'], ['suite', 'ste'], ['building', 'bldg'],
  ['first', '1st'], ['second', '2nd'], ['third', '3rd'], ['fourth', '4th'], ['fifth', '5th'],
];
const ADDR_ALIAS = new Map<string, string>([...ADDR_WORDS, ...ADDR_WORDS.map(([a, b]) => [b, a] as [string, string]), ['av', 'ave'], ['str', 'st']]);
/** The other spelling of an address word ("street" ↔ "st"), else null. */
export const addrAlias = (w: string) => ADDR_ALIAS.get(w) ?? null;
