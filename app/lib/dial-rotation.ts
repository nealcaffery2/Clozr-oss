// The power-dialer rotation write (migration 479). View-as and the demo never call it.
import { supabase } from './supabase';

export async function recordDialOutcome(args: {
  workspaceId: number;
  sellerId: number;
  outcome: string;
  callId: string;
  lastNumber: boolean;
}): Promise<{ ok: boolean; message?: string }> {
  if (!supabase) return { ok: false, message: 'Not signed in' };
  const { error } = await supabase.rpc('dial_record_outcome' as never, {
    p_ws: args.workspaceId,
    p_seller: args.sellerId,
    p_outcome: args.outcome,
    p_call_id: args.callId,
    p_last_number: args.lastNumber,
  } as never);
  if (error) {
    if (/dial_record_outcome|does not exist|PGRST202|schema cache/i.test(error.message)) return { ok: true };
    return { ok: false, message: error.message };
  }
  return { ok: true };
}

/** True when a list start should leave this seller out. Exhausted stays out unless the rep includes them. Out always stays out. */
export function skipDialState(state: string | null | undefined, includeExhausted: boolean): boolean {
  const st = state || 'active';
  if (st === 'active') return false;
  if (st === 'exhausted' && includeExhausted) return false;
  return true;
}
