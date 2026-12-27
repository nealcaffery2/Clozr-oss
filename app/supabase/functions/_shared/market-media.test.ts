// deno run supabase/functions/_shared/market-media.test.ts
import { buyerPhotoSet, lockCard, mediaKind, toMarketCard } from './marketplace-public.ts';
const eq = (n: string, g: unknown, w: unknown) => { if (JSON.stringify(g) !== JSON.stringify(w)) { console.log('FAIL', n, g, w); Deno.exit(1); } };
eq('matterport is a tour', mediaKind('https://my.matterport.com/show/?m=abc'), 'tour');
eq('asteroom is a tour', mediaKind('https://www.asteroom.com/view/xyz'), 'tour');
eq('youtube is a video', mediaKind('https://youtu.be/abc123'), 'video');
eq('mp4 is a video', mediaKind('https://cdn.example.com/walk.mp4?x=1'), 'video');
eq('video content type', mediaKind('https://storage.example.com/obj/123', 'video/quicktime'), 'video');
eq('plain page is neither', mediaKind('https://drive.google.com/folder/abc'), null);
eq('contract never passes', mediaKind('https://youtu.be/assignment-contract'), null);
eq('http refused', mediaKind('http://youtu.be/abc'), null);
const card = toMarketCard({ slug: 's', url: 'u', showAddress: true, headline: null, workspaceId: 11, dealId: 1, stage: 'Ready To Market',
  asking: null, marketed: 200000, offer: 180000, arv: 300000, rehab: 20000, occupancy: null, heroUrl: null, buyerReportUrl: null, cmaUrl: null,
  updatedAt: null, line1: '1 Main St', city: 'San Antonio', state: 'TX', zip: '78201', beds: 3, baths: 2, sqft: 1500, lat: 29.4, lng: -98.5, photos: [],
  media: [{ type: 'tour', url: 'https://my.matterport.com/show/?m=abc', name: '3D' }, { type: 'video', url: 'https://youtu.be/deed-123', name: 'x' }] });
eq('full card keeps the tour, drops the deed link', (card.media as unknown[]).length, 1);
const locked = lockCard(card);
eq('teaser has no media links', locked.media, []);
eq('full card counts only valid media', card.mediaCount, 1);
eq('teaser keeps the count', locked.mediaCount, 1);
console.log('market media ok');
// One photo set per deal: our uploads win over COMPR's copies of them.
const own = [{ url: 'https://a.example.com/1.jpg', name: 'front.jpg' }, { url: 'https://a.example.com/2.jpg', name: 'kitchen.jpg' }];
const copies = [{ url: 'https://underwriting.example.com/api/photo?pos=0', name: 'COMPR photo 1' }, { url: 'https://underwriting.example.com/api/photo?pos=1', name: 'COMPR photo 2' }];
eq('uploads beat COMPR copies', buyerPhotoSet([own[0], copies[0], own[1], copies[1]]), own.map((r) => r.url));
eq('COMPR copies when nothing else', buyerPhotoSet(copies), copies.map((r) => r.url));
eq('capped', buyerPhotoSet(own, 1).length, 1);
console.log('ok');
