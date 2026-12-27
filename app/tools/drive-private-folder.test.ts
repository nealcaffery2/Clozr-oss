// A Drive photos folder shared only with us (not "anyone with the link") is
// read with the workspace's Google login: the public embed fails, the Drive
// API lister walks it, subfolders included.
// Run: npx tsx tools/drive-private-folder.test.ts
import { driveApiLister, driveLinks, resolveDrivePhotos } from '../supabase/functions/_shared/drive-photos';

function eq(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    console.error('FAIL', name, '\n got ', got, '\n want', want);
    process.exitCode = 1;
  } else console.log('ok', name);
}

const FOLDER = 'https://www.googleapis.com/drive/v3/files';
const tree: Record<string, { id: string; name: string; mimeType: string }[]> = {
  root1234567890: [
    { id: 'img1aaaaaaaaaa', name: 'IMG_0137.JPEG', mimeType: 'image/jpeg' },
    { id: 'sub1aaaaaaaaaa', name: 'Kitchen', mimeType: 'application/vnd.google-apps.folder' },
    { id: 'doc1aaaaaaaaaa', name: 'notes.pdf', mimeType: 'application/pdf' },
  ],
  sub1aaaaaaaaaa: [{ id: 'img2aaaaaaaaaa', name: 'IMG_0138.HEIC', mimeType: 'image/heic' }],
};
let sawAuth = '';
const api = (async (url: string, init?: { headers?: Record<string, string> }) => {
  sawAuth = init?.headers?.Authorization ?? '';
  if (!String(url).startsWith(FOLDER)) return new Response('', { status: 404 });
  const id = /'([^']+)' in parents/.exec(decodeURIComponent(String(url)))?.[1] ?? '';
  const files = tree[id];
  return files ? Response.json({ files }) : new Response('{}', { status: 404 });
}) as unknown as typeof fetch;
// The public embed answers Google's error page for a private folder.
const embed = (async () => new Response('Error 500', { status: 500 })) as unknown as typeof fetch;

const links = driveLinks('https://drive.google.com/drive/u/1/folders/root1234567890');

void (async () => {
  const anon = await resolveDrivePhotos(links, { fetcher: embed });
  eq('public embed: no photos, one failed folder', [anon.photos.length, anon.failed], [0, 1]);

  const r = await resolveDrivePhotos(links, { list: driveApiLister('tok', api) });
  eq('login lister: photos from the folder and its subfolder', r.photos.map((p) => p.id), ['img1aaaaaaaaaa', 'img2aaaaaaaaaa']);
  eq('login lister: nothing failed', r.failed, 0);
  eq('login lister: sends the token', sawAuth, 'Bearer tok');

  const gone = await resolveDrivePhotos(driveLinks('https://drive.google.com/drive/folders/missing0000000'), { list: driveApiLister('tok', api) });
  eq('a folder the login cannot open still counts as failed', [gone.photos.length, gone.failed], [0, 1]);
})();
