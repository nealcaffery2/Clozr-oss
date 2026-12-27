import assert from 'node:assert/strict';
import { loadDealGallery, withGallery } from '../lib/crm';
import type { Deal } from '../lib/clozr-types';

async function test() {
  const path = 'ws/11/deals/42/front.jpeg';
  const missing = 'ws/11/deals/42/missing.jpeg';
  const publicUrl = 'https://cdn.example/back.jpeg';
  const front = (token: string) => `/object/sign/deal-files/${path}?token=${token}`;
  const originalFetch = globalThis.fetch;
  let signedRequests = 0;
  let galleryPages = 0;
  globalThis.fetch = async (input, init) => {
    const route = new URL(input instanceof Request ? input.url : String(input));
    if (route.pathname === '/rest/v1/deal_files') {
      assert.equal(route.searchParams.get('kind'), 'eq.photo');
      assert.equal(route.searchParams.get('or'), '(url.not.is.null,storage_path.not.is.null)');
      galleryPages += 1;
      if (galleryPages === 1) {
        return Response.json(Array.from({ length: 1000 }, (_, index) => ({
          id: index + 1, created_at: '2026-12-06T12:00:00Z',
          deal_id: 41, url: `https://cdn.example/other-${index}.jpeg`, storage_path: null,
        })));
      }
      assert.equal(route.searchParams.get('created_at'), 'gte.2026-12-06T12:00:00Z');
      return Response.json([
        { deal_id: 42, url: null, storage_path: path, source: 'upload', is_cover: true, position: 0 },
        { deal_id: 42, url: publicUrl, storage_path: null, source: 'link', is_cover: false, position: 1 },
        { deal_id: 42, url: null, storage_path: missing, source: 'upload', is_cover: false, position: 2 },
      ]);
    }
    assert.equal(route.pathname, '/storage/v1/object/sign/deal-files');
    assert.deepEqual(JSON.parse(String(init?.body)).paths, [path, missing]);
    signedRequests += 1;
    return Response.json([
      { path, signedURL: front('fresh'), error: null },
      { path: missing, signedURL: null, error: 'Object not found' },
    ]);
  };
  try {
    const photos = await loadDealGallery([41, 42]);
    assert.ok(photos);
    assert.equal(galleryPages, 2);
    const rows = photos.filter((row) => row.deal_id === 42);
    const signedUrl = rows[0]?.url;
    assert.ok(signedUrl?.includes(front('fresh')));
    assert.deepEqual(rows.map((row) => row.url), [signedUrl, publicUrl]);
    const expired = signedUrl.replace('token=fresh', 'token=expired');
    const deal = withGallery({ id: 'd42', photoUrl: expired, photos: [expired] } as Deal, rows);
    assert.equal(deal.photoUrl, signedUrl);
    assert.deepEqual(deal.photos, [signedUrl, publicUrl]);
    assert.equal(signedRequests, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

void test().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
