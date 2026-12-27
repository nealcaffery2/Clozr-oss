/**
 * One bell row per workspace owner and admin when a blast pauses for the
 * Telnyx balance, and one when it resumes. Same shape as the number-guard
 * notes: a row each, category Dispo, the deal attached so the bell opens it.
 */
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';

export async function notifyDispoFunds(
  admin: SupabaseClient,
  kind: 'pause' | 'resume',
  campaign: { id: number; workspace_id: number; deal_id: number },
): Promise<void> {
  try {
    const { data: admins, error } = await admin.from('workspace_members').select('user_id')
      .eq('workspace_id', campaign.workspace_id).in('role', ['owner', 'admin']);
    if (error || !admins?.length) return;
    const title = kind === 'pause' ? 'Blast paused: Telnyx balance' : 'Blast resumed';
    const body = kind === 'pause'
      ? 'The Telnyx balance is too low to keep sending. Queued texts stay queued. Add funds and the blast resumes on its own.'
      : 'The Telnyx balance covers what is still queued, so the blast is running again.';
    const rows = (admins as { user_id: string }[]).map((a) => ({
      workspace_id: campaign.workspace_id,
      user_id: a.user_id,
      category: 'Dispo',
      title,
      body,
      deal_id: campaign.deal_id,
      payload: { campaign_id: campaign.id, reason: 'insufficient_funds', event: kind },
    }));
    const { error: ins } = await admin.from('notifications').insert(rows);
    if (ins) console.error('dispo funds notify', ins.message);
  } catch (e) {
    console.error('dispo funds notify', e instanceof Error ? e.message : 'failed');
  }
}
