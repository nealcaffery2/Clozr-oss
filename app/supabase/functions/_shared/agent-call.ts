/**
 * A voice agent's browser call as a call row: who may pull it and what the
 * row holds. The pure half of agent-call-pull.ts (no Deno, no network), so
 * tools/instant-offer.test.ts pins it.
 */
import { parsePostCall, toE164 } from './voice-agent.ts';

export type PullResult = 'filed' | 'already' | 'not_ready' | 'too_short' | 'no_key' | 'not_allowed' | `error ${string}`;

/** Under this a "call" is a page that opened the widget and left. */
export const MIN_CALL_SECS = 5;

/** The agents an ingest key may pull calls for. */
export function allowedAgents(settings: unknown): string[] {
  const s = (settings && typeof settings === 'object' ? settings : {}) as { call_agent_ids?: unknown };
  const raw = Array.isArray(s.call_agent_ids) ? s.call_agent_ids : typeof s.call_agent_ids === 'string' ? s.call_agent_ids.split(',') : [];
  return raw.map((x) => String(x).trim()).filter((x) => /^agent_[A-Za-z0-9]{8,}$/.test(x));
}

/**
 * What to do with a conversation as ElevenLabs returns it: the call row, or
 * why there is none yet. Pure, so the test pins it without a network.
 */
export function callRowFrom(
  conv: unknown, who: { ws: number; sellerId: number; phone?: string | null }, agents: string[],
): { row: Record<string, unknown> } | { skip: PullResult } {
  const c = (conv && typeof conv === 'object' ? conv : {}) as Record<string, unknown>;
  if (typeof c.agent_id !== 'string' || !agents.includes(c.agent_id)) return { skip: 'not_allowed' };
  if (c.status !== 'done') return { skip: 'not_ready' };
  const pc = parsePostCall({ type: 'post_call_transcription', data: c });
  if (!pc) return { skip: 'error unreadable conversation' };
  if ((pc.durationS ?? 0) < MIN_CALL_SECS || !pc.transcript) return { skip: 'too_short' };
  return {
    row: {
      workspace_id: who.ws, seller_id: who.sellerId, buyer_id: null,
      channel: 'call', direction: 'inbound', occurred_at: pc.occurredAt,
      from_phone: toE164(who.phone ?? '') ?? null, to_phone: null,
      summary: pc.summary, transcript: pc.transcript, transcript_status: 'completed',
      duration_s: pc.durationS, status: 'completed', source: 'elevenlabs', source_id: 'el:' + pc.conversationId,
      transcript_segments: pc.segments, call_origin: 'ai_agent',
    },
  };
}
