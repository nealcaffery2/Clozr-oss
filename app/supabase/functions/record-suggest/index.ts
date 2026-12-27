/**
 * POST /record-suggest: disconnected from Claude.
 *
 * Suggested record updates no longer call any model. The function stays
 * deployed so an older open tab gets an empty list instead of an error.
 * The Claude version lives in git history before this change.
 */
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { corsFor, jsonWith } from '../_shared/security.ts';

Deno.serve((req) => {
  const CORS = corsFor(req);
  const json = jsonWith(CORS);
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  return json({ ok: true, suggestions: [] });
});
