// A tab keeps the code it loaded until it reloads. One opened before a deploy
// went on saving with the old code: 1331 S Sample St (2026-11-23) was added
// from a tab still on the build before the Quick add fix, so it got no deal.
//
// Each Vercel build stamps its commit into the bundle (vite.config define) and
// into /version.json. A tab compares the two now and then and, when the site
// has moved on, offers a reload (NewVersionCard). Locally there is no stamp,
// so nothing is ever stale.

/** The build this tab runs. Empty outside a Vercel build. */
export const BUILD: string = process.env.CLOZR_BUILD || '';

/** True when /version.json names a different build than this tab's. A missing or unreadable answer is never stale. */
export function isStale(mine: string, served: unknown): boolean {
  const build = served && typeof served === 'object' && typeof (served as { build?: unknown }).build === 'string'
    ? (served as { build: string }).build : '';
  return !!mine && !!build && build !== mine;
}

/** What the site serves now, or null when it can't be read (offline, a deploy mid-flight). */
export async function servedBuild(): Promise<unknown> {
  try {
    const r = await fetch('/version.json', { cache: 'no-store' });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}
