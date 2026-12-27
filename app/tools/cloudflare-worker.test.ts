// The Cloudflare Worker (cloudflare/worker.ts) serves vercel.json's redirects,
// rewrites and headers. Assets and the network are faked; nothing leaves the machine.
// Run: npx tsx tools/cloudflare-worker.test.ts
import assert from 'node:assert/strict';
import worker from '../cloudflare/worker.ts';

const FILES = new Set(['/', '/app', '/demo', '/login']);
const assets = { fetch: async (req: Request) => {
  const path = new URL(req.url).pathname;
  return FILES.has(path) ? new Response(`file ${path}`) : new Response('404 page', { status: 404 });
} };
let proxied = '';
globalThis.fetch = (async (req: Request) => { proxied = req.url; return new Response(null, { status: 302, headers: { Location: '/app/settings' } }); }) as typeof fetch;

const get = (path: string) => worker.fetch(new Request('https://clozr.example' + path), { ASSETS: assets });

let res = await get('/app/people/s42');
assert.equal(await res.text(), 'file /app', 'an app path serves the app page');
assert.equal(res.headers.get('Cache-Control'), 'no-store', 'app paths are never cached');
assert.match(res.headers.get('X-Robots-Tag') ?? '', /noindex/, 'app paths are noindex');
assert.ok(res.headers.get('Content-Security-Policy'), 'the CSP is sent');

res = await get('/demo/deals');
assert.equal(await res.text(), 'file /demo', 'a demo path serves the demo page');

res = await get('/');
assert.equal(res.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate', 'the home page stays cacheable');
assert.equal(res.headers.get('X-Frame-Options'), 'DENY');

res = await get('/sign/abc');
assert.equal(res.headers.get('X-Frame-Options'), 'SAMEORIGIN', 'the signing page can be framed by us');

res = await get('/docs?contract=12');
assert.equal(res.status, 307);
assert.equal(new URL(res.headers.get('Location')!).pathname, '/app/contracts/k12', '/docs?contract=N goes to the contract');
assert.equal((await get('/docs?contract=abc')).status, 404, 'a non-numeric contract is not redirected');
assert.equal(new URL((await get('/clozr/x')).headers.get('Location')!).pathname, '/app/calendar');

res = await get('/oauth/google/callback?code=c1&state=s1');
assert.equal(proxied, 'https://your-project-ref.supabase.co/functions/v1/google-oauth/callback?code=c1&state=s1', 'the Google callback is proxied with its query');
assert.equal(res.status, 302, 'the function redirect passes through');

assert.equal((await get('/nope')).status, 404, 'a missing page is a 404');
console.log('cloudflare-worker ok');
