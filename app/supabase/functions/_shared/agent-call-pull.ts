/**
 * A voice agent's browser call, filed as a call on the person.
 *
 * A phone call reaches us through voice-agent/post-call, which places it by
 * the phone line. The website's Rose talks in the browser: there is no line,
 * so that webhook has nobody to file the call on. The site knows who it was
 * talking to, so it names the conversation and the person (ingest `call.log`,
 * or conversation_id on `instant_offer.log`) and this pulls the transcript,
 * summary and audio from ElevenLabs and writes the same communications row a
 * phone call gets: source elevenlabs, source_id el:<conversation>.
 *
 * A key may only pull the agents its ingest source names
 * (settings.call_agent_ids), so a lead key cannot read another agent's calls.
 */
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { callRowFrom, type PullResult } from './agent-call.ts';

const RECORDING_BUCKET = 'call-recordings';

/** The agent call's audio, copied once into our bucket so the call row plays it. */
export async function copyAgentAudio(admin: SupabaseClient, ws: number, conversationId: string): Promise<'copied' | 'no_key' | `audio ${number}`> {
  const apiKey = Deno.env.get('ELEVENLABS_API_KEY');
  if (!apiKey) return 'no_key';
  const base = Deno.env.get('ELEVENLABS_API_BASE') || 'https://api.elevenlabs.io';
  const res = await fetch(`${base}/v1/convai/conversations/${encodeURIComponent(conversationId)}/audio`, { headers: { 'xi-api-key': apiKey } });
  if (!res.ok) { await res.body?.cancel(); return `audio ${res.status}`; }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const type = res.headers.get('content-type')?.split(';')[0] || 'audio/mpeg';
  const path = `${ws}/el-${conversationId}.${type.includes('wav') ? 'wav' : 'mp3'}`;
  const up = await admin.storage.from(RECORDING_BUCKET).upload(path, bytes, { contentType: type, upsert: true });
  if (up.error) throw new Error(up.error.message);
  const { error } = await admin.from('communications').update({ recording_url: `storage:${RECORDING_BUCKET}/${path}` })
    .eq('workspace_id', ws).eq('source', 'elevenlabs').eq('source_id', 'el:' + conversationId);
  if (error) throw new Error(error.message);
  return 'copied';
}

export async function pullAgentCall(
  admin: SupabaseClient, who: { ws: number; sellerId: number; phone?: string | null }, conversationId: string, agents: string[],
): Promise<PullResult> {
  if (!agents.length) return 'not_allowed';
  const at = { workspace_id: who.ws, source: 'elevenlabs', source_id: 'el:' + conversationId };
  const { data: have } = await admin.from('communications').select('id, recording_url').match(at).maybeSingle();
  if (have?.recording_url) return 'already';
  const apiKey = Deno.env.get('ELEVENLABS_API_KEY');
  if (!apiKey) return 'no_key';
  if (!have) {
    const base = Deno.env.get('ELEVENLABS_API_BASE') || 'https://api.elevenlabs.io';
    const res = await fetch(`${base}/v1/convai/conversations/${encodeURIComponent(conversationId)}`, { headers: { 'xi-api-key': apiKey } });
    if (!res.ok) { await res.body?.cancel(); return `error conversation ${res.status}`; }
    const made = callRowFrom(await res.json(), who, agents);
    if ('skip' in made) return made.skip;
    const { error } = await admin.from('communications').upsert(made.row, { onConflict: 'workspace_id,source,source_id' });
    if (error) return `error ${error.message}`;
  }
  const audio = await copyAgentAudio(admin, who.ws, conversationId).catch((e) => `error ${String(e)}`);
  if (audio !== 'copied') console.error('agent-call-pull audio', { conversation: conversationId, audio });
  return 'filed';
}

/**
 * The transcript is ready a little after the call ends. Tries a few times
 * inside the caller's waitUntil; the site posts call.log again on its next
 * delivery, so a call that outlasts these is still picked up.
 */
export async function pullAgentCallSoon(
  admin: SupabaseClient, who: { ws: number; sellerId: number; phone?: string | null }, conversationId: string, agents: string[],
  waitsMs: number[] = [0, 8000, 20000, 40000],
): Promise<PullResult> {
  let last: PullResult = 'not_ready';
  for (const ms of waitsMs) {
    if (ms) await new Promise((r) => setTimeout(r, ms));
    last = await pullAgentCall(admin, who, conversationId, agents);
    if (last !== 'not_ready') break;
  }
  if (last !== 'filed' && last !== 'already') console.warn('agent-call-pull', { conversation: conversationId, result: last });
  return last;
}
