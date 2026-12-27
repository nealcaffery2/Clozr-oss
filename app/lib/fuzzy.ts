// A typo is still a hit: "whitehal", "mulbery", "burges", "smtih" find
// Sage Hill, Mulberry, Burgess, Smith. Only words of four letters or more,
// never a word with digits in it (406 is not 405), one slip for a short
// word and two for a long one. Pure; lib/command.ts runs it.

/** `a` against the first `bl` letters of `b`: one insert, delete, change, or swap of two neighbours. Linear, no allocation. */
function within1(a: string, b: string, bl: number): boolean {
  const al = a.length;
  if (al === bl) {
    let i = 0;
    while (i < al && a.charCodeAt(i) === b.charCodeAt(i)) i++;
    if (i >= al - 1) return true;
    // A change at i, or a swap of i and i+1; the rest must agree.
    const swap = a.charCodeAt(i) === b.charCodeAt(i + 1) && a.charCodeAt(i + 1) === b.charCodeAt(i);
    for (let k = swap ? i + 2 : i + 1; k < al; k++) if (a.charCodeAt(k) !== b.charCodeAt(k)) return false;
    return true;
  }
  const [s, sl, l] = al < bl ? [a, al, b] : [b, bl, a];
  if (Math.abs(al - bl) !== 1) return false;
  let i = 0;
  while (i < sl && s.charCodeAt(i) === l.charCodeAt(i)) i++;
  for (; i < sl; i++) if (s.charCodeAt(i) !== l.charCodeAt(i + 1)) return false;
  return true;
}

// Rows reused across calls: words here are short (a query word, a hay word).
const R0 = new Int32Array(64), R1 = new Int32Array(64), R2 = new Int32Array(64);

/** Within `max` edits (insert, delete, change, swap two neighbours) of the first `bl` letters of `b` (all of it by default). */
export function editsWithin(a: string, b: string, max: number, bl: number = b.length): boolean {
  if (Math.abs(a.length - bl) > max) return false;
  if (max === 1) return within1(a, b, bl);
  if (a.length >= 63 || bl >= 63) return false;
  // Optimal string alignment distance over three reused rows, stopping once a row is past max.
  let prev2 = R2, prev = R0, cur = R1;
  for (let j = 0; j <= bl; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let low = i;
    for (let j = 1; j <= bl; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a.charCodeAt(i - 1) === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) v = Math.min(v, prev2[j - 2]! + 1);
      cur[j] = v;
      if (v < low) low = v;
    }
    if (low > max) return false;
    const t = prev2; prev2 = prev; prev = cur; cur = t;
  }
  return prev[bl]! <= max;
}

/** How many slips a typed word may carry; 0 means it must be typed right. */
export const slipsFor = (w: string) => (w.length < 4 || /\d/.test(w) ? 0 : w.length >= 8 ? 2 : 1);

// ponytail: plain Map cache of split hays, cleared whole at 60k; an LRU if memory ever matters.
const wordsCache = new Map<string, string[]>();
const wordsOfHay = (hay: string): string[] => {
  let w = wordsCache.get(hay);
  if (!w) {
    if (wordsCache.size > 60_000) wordsCache.clear();
    w = hay.split(/[^a-z0-9]+/).filter((x) => x.length >= 3);
    wordsCache.set(hay, w);
  }
  return w;
};

/**
 * `w` (lowercase letters and digits) is a typo away from a word of `hay`, or
 * from the start of a longer one ("whiteh" with a slip still starts Sage Hill).
 */
export function nearWord(w: string, hay: string): boolean {
  const max = slipsFor(w);
  if (!max) return false;
  for (const h of wordsOfHay(hay)) {
    if (h.length >= w.length - max && editsWithin(w, h, max)) return true;
    if (h.length > w.length && editsWithin(w, h, max, w.length)) return true;
  }
  return false;
}
