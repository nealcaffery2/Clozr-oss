// Marketplace access tokens.  Run:  deno run --allow-env supabase/functions/listing/access.test.ts
// The function module starts its server on import, so serve is stubbed first.
let handler: (req: Request) => Promise<Response>;
(Deno as unknown as { serve: (fn: typeof handler) => unknown }).serve = (fn) => { handler = fn; return {}; };
Deno.env.set('SUPABASE_URL', 'https://local.test');
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'test-service-role');
Deno.env.set('LISTING_SECRET', 'test-secret');
const { accessToken, readAccessToken, listingToken, readListingToken, shareToken, readShareToken } = await import('./index.ts');

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failed++;
    console.log(`FAIL ${name}\n  got:  ${g}\n  want: ${w}`);
  }
}

const t = await accessToken(11, 4242);
const claim = await readAccessToken(t);
eq('round trip workspace', claim?.w, 11);
eq('round trip buyer', claim?.b, 4242);
eq('expires in about 180 days', Math.round(((claim?.e ?? 0) * 1000 - Date.now()) / 86_400_000), 180);

const [body, sig] = t.split('.');
const forged = btoa(JSON.stringify({ w: 11, b: 1, e: claim?.e })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
eq('edited buyer is refused', await readAccessToken(`${forged}.${sig}`), null);
eq('bad signature is refused', await readAccessToken(`${body}.${sig.slice(0, -2)}xx`), null);
eq('junk is refused', await readAccessToken('nope'), null);
eq('non-string is refused', await readAccessToken(42), null);

const link = await listingToken({ w: 11, d: 3690, b: 4242 });
eq('campaign link token is not marketplace access', await readAccessToken(link), null);
eq('marketplace access is not a campaign link token', await readListingToken(t), null);

const expiredBody = btoa(JSON.stringify({ w: 11, b: 4242, e: Math.floor(Date.now() / 1000) - 10 })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
eq('expired access is refused', await readAccessToken(`${expiredBody}.${sig}`), null);

const share = await shareToken(11, 14);
const sc = await readShareToken(share);
eq('share round trip workspace', sc?.w, 11);
eq('share expires in 14 days', Math.round(((sc?.e ?? 0) * 1000 - Date.now()) / 86_400_000), 14);
eq('share link is not buyer access', await readAccessToken(share), null);
eq('buyer access is not a share link', await readShareToken(t), null);
eq('campaign link is not a share link', await readShareToken(link), null);
const [sBody, sSig] = share.split('.');
const forgedShare = btoa(JSON.stringify({ w: 11, e: (sc?.e ?? 0) + 86400 * 365 })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
eq('extended share expiry is refused', await readShareToken(`${forgedShare}.${sSig}`), null);
const expiredShare = await shareToken(11, -1);
eq('expired share is refused', await readShareToken(expiredShare), null);
eq('share body intact', typeof sBody, 'string');


const links = [
  { id: 1, deal_id: 3692, workspace_id: 11, slug: 'oak', show_address: true, on_marketplace: true, allow_offers: true },
  { id: 2, deal_id: 3693, workspace_id: 11, slug: 'pine', show_address: true, on_marketplace: true, allow_offers: true },
  { id: 3, deal_id: 3694, workspace_id: 11, slug: 'private', show_address: true, on_marketplace: false, allow_offers: true },
];
const deals = links.map((link) => ({ id: link.deal_id, workspace_id: 11, property_id: link.id, stage: 'Ready To Market', marketed_price: 240_000 }));
const properties = links.map((link) => ({ id: link.id, line1: `100 ${link.slug} street`, city: 'Dallas', state: 'TX' }));
let offer: Record<string, unknown> | undefined;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const table = url.pathname.split('/').at(-1);
  const q = url.searchParams;
  if (table === 'rate_limit_hit') return Response.json({ allowed: true });
  if (table === 'dispo_public_offer') {
    offer = JSON.parse(String(init?.body));
    return Response.json(99);
  }
  if (table === 'workspaces') return Response.json([{ id: 11, name: 'Acme Homes' }]);
  if (table === 'deal_public_links') {
    return Response.json(links.filter((link) =>
      (!q.has('slug') || q.get('slug') === `eq.${link.slug}`)
      && (!q.has('deal_id') || q.get('deal_id') === `eq.${link.deal_id}`)
      && (!q.has('on_marketplace') || link.on_marketplace)));
  }
  if (table === 'deals') return Response.json(deals.filter((deal) => !q.get('id')?.startsWith('eq.') || q.get('id') === `eq.${deal.id}`));
  if (table === 'properties') return Response.json(properties.filter((prop) => !q.get('id')?.startsWith('eq.') || q.get('id') === `eq.${prop.id}`));
  return Response.json([]);
};

const send = (path: string, init?: RequestInit) => handler(new Request('https://local.test/listing/' + path, init));
const scoped = await listingToken({ w: 11, d: 3692, b: 4242 });
const oldLink = await (await send(`oak?marketplace=1&t=${scoped}`)).json();
eq('old Clozr link opens the corresponding marketplace detail', oldLink.marketplace, `https://www.yourcompany.com/marketplace/deal?id=3692#t=${scoped}`);
eq('private listing keeps its HTML', (await send('private?marketplace=1')).headers.get('content-type')?.includes('text/html'), true);
const unlocked = await (await send(`market.json?deal=3692&t=${scoped}`)).json();
eq('campaign token does not sign the visitor into the buyers list', unlocked.member, false);
eq('campaign token unlocks only its deal', unlocked.deals.map((d: { deal_id: number; locked?: boolean }) => [d.deal_id, !!d.locked]), [[3692, false], [3693, true]]);
eq('campaign token selects its offer slug', unlocked.trackedSlug, 'oak');
const wrongDeal = await (await send(`market.json?deal=3693&t=${scoped}`)).json();
eq('campaign token cannot unlock a different deal', wrongDeal.trackedSlug, null);
const wrongWorkspace = await listingToken({ w: 12, d: 3692, b: 4242 });
const wrongMarket = await (await send(`market.json?deal=3692&t=${wrongWorkspace}`)).json();
eq('campaign token cannot unlock a different workspace', wrongMarket.trackedSlug, null);
const posted = await send('offer', { method: 'POST', body: JSON.stringify({ slug: unlocked.trackedSlug, t: scoped, via: 'marketplace', amount: 230_000 }) });
eq('marketplace offer is accepted through the tracked link', posted.status, 200);
eq('marketplace offer attributes the buyer', offer?.p_buyer_id, 4242);
eq('marketplace offer attributes the listing', offer?.p_link_id, 1);

if (failed) {
  console.log(`${failed} failed`);
  Deno.exit(1);
}
console.log('listing access ok');
