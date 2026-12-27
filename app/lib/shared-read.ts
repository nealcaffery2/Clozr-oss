// One network read for callers that ask the same thing at the same moment.
// The Inbox and the side menu's unread badge mount the same hooks, so every
// open read the email list twice and the inbox state four times over. Only a
// read still on its way that started within WINDOW_MS is shared: a later ask
// (a live change, a reload) always reads again, so nothing is served stale.
// Callers share one result object: treat it as read-only.
// `npx tsx tools/shared-read.test.ts`

export const SHARE_WINDOW_MS = 300;
const pending = new Map<string, { at: number; read: Promise<unknown> }>();

export function sharedRead<T>(key: string, read: () => Promise<T>, now: number = Date.now()): Promise<T> {
  const hit = pending.get(key);
  if (hit && now - hit.at < SHARE_WINDOW_MS) return hit.read as Promise<T>;
  const mine = read();
  pending.set(key, { at: now, read: mine });
  const done = () => { if (pending.get(key)?.read === mine) pending.delete(key); };
  mine.then(done, done);
  return mine;
}
