// Two reps prospecting the same buyers: a buyer whose most recent real
// conversation was with another rep stays with that rep (migration 538,
// buyers_spoken_for). This is the browser's side: ask about a set of buyers,
// leave the held ones off, and say what happened in one sentence.
//
// Never held: the VIP list, funds, and buyers tagged `white-flag` (national
// partners and vendors the team calls together).
import { supabase } from './supabase';

/** The tag that puts a buyer on the list anyone can call. */
export const WHITE_FLAG_TAG = 'white-flag';

export type SpokenRow = {
  buyerId: number;
  /** The other rep who called them last, answered or not. */
  calledBy: string | null;
  /** Set when their latest conversation was with another rep. */
  talkedBy: string | null;
  whiteFlag: boolean;
};

const CHUNK = 400;

/** Who else has called these buyers. Empty when the check cannot be made: the queue then works as it did. */
export async function buyersSpokenFor(workspaceId: number, buyerIds: number[]): Promise<SpokenRow[]> {
  if (!supabase || !buyerIds.length) return [];
  const out: SpokenRow[] = [];
  for (let i = 0; i < buyerIds.length; i += CHUNK) {
    const { data, error } = await supabase.rpc('buyers_spoken_for', { p_workspace: workspaceId, p_buyer_ids: buyerIds.slice(i, i + CHUNK) });
    if (error) { console.warn('buyers_spoken_for', error.message); return []; }
    for (const r of data ?? []) {
      out.push({ buyerId: Number(r.buyer_id), calledBy: r.called_by, talkedBy: r.talked_by, whiteFlag: r.white_flag === true });
    }
  }
  return out;
}

const people = (n: number) => `${n} ${n === 1 ? 'buyer' : 'buyers'}`;

/**
 * Who is left off and the sentence the rep reads. Pure.
 *   "Alex has called 28 of these 128 and talked with 8. Those 8 stay with Alex."
 */
export function overlapOf(rows: SpokenRow[], picked: number, nameOf: (userId: string) => string): { held: Set<number>; line: string } {
  const held = new Set<number>();
  const by = new Map<string, { called: number; talked: number }>();
  let shared = 0;
  const tally = (id: string) => by.get(id) ?? by.set(id, { called: 0, talked: 0 }).get(id)!;
  for (const r of rows) {
    if (r.calledBy) tally(r.calledBy).called += 1;
    if (!r.talkedBy) continue;
    if (r.whiteFlag) { shared += 1; continue; }
    held.add(r.buyerId);
    // Their conversation may be older than someone else's last ring: count them as called by the rep who talked to them too.
    if (r.calledBy !== r.talkedBy) tally(r.talkedBy).called += 1;
    tally(r.talkedBy).talked += 1;
  }
  const reps = [...by.entries()].filter(([, v]) => v.called > 0).sort((a, b) => b[1].talked - a[1].talked || b[1].called - a[1].called);
  if (!reps.length) return { held, line: '' };
  const parts = reps.slice(0, 3).map(([id, v]) => `${nameOf(id)} has called ${v.called} of these ${picked}${v.talked ? ` and talked with ${v.talked}` : ''}`);
  const tail = held.size
    ? (reps.filter(([, v]) => v.talked > 0).length === 1
      ? ` ${held.size === 1 ? 'That one stays' : `Those ${held.size} stay`} with ${nameOf(reps.find(([, v]) => v.talked > 0)![0])}.`
      : ` ${people(held.size)} left off: they stay with whoever talked to them.`)
    : '';
  return { held, line: parts.join('; ') + '.' + tail + (shared ? ` ${people(shared)} on the white flag list kept.` : '') };
}

/** The ids to keep, and the sentence. `line` is empty when nobody else has called any of them. */
export async function keepOffSpokenFor(workspaceId: number, buyerIds: number[], nameOf: (userId: string) => string): Promise<{ ids: number[]; held: Set<number>; line: string }> {
  const rows = await buyersSpokenFor(workspaceId, buyerIds).catch(() => [] as SpokenRow[]);
  const o = overlapOf(rows, buyerIds.length, nameOf);
  return { ids: buyerIds.filter((n) => !o.held.has(n)), held: o.held, line: o.line };
}
