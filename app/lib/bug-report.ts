// The team bug button: screenshots to the private bug-shots bucket, then one
// bug_reports row (migration 542). The twice-daily bug sweep picks it up.

import { supabase } from './supabase';

const MAX_SHOT = 10 * 1024 * 1024;

export async function sendBugReport(input: { body: string; screen: string | null; shots: File[] }): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!supabase) return { ok: false, message: 'Supabase is not configured.' };
  const body = input.body.trim();
  if (!body) return { ok: false, message: 'Say what went wrong.' };
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth.user?.id;
  if (!uid) return { ok: false, message: 'Sign in first.' };

  const paths: string[] = [];
  for (const [i, file] of input.shots.entries()) {
    if (!file.type.startsWith('image/')) return { ok: false, message: `${file.name} is not an image.` };
    if (file.size > MAX_SHOT) return { ok: false, message: `${file.name} is over 10 MB.` };
    const ext = (file.type.split('/')[1] || 'png').replace(/[^a-z0-9]/g, '') || 'png';
    const path = `${uid}/${Date.now()}-${i}.${ext}`;
    const up = await supabase.storage.from('bug-shots').upload(path, file, { contentType: file.type });
    if (up.error) return { ok: false, message: up.error.message };
    paths.push(path);
  }

  const { error } = await supabase.from('bug_reports' as never).insert({
    body: body.slice(0, 5000),
    screen: input.screen?.slice(0, 200) ?? null,
    path: (window.location.pathname + window.location.hash).slice(0, 500),
    user_agent: navigator.userAgent.slice(0, 400),
    shots: paths,
  } as never);
  return error ? { ok: false, message: error.message } : { ok: true };
}
