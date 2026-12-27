// Private Drive photos as copies we can serve. A photo in a folder shared only
// with the workspace's Google login has an lh3 link that a server cannot
// open and a browser only opens when signed in to
// that same Google account (the record's gallery drew blanks). Each such
// photo is copied once into deal-files (Drive's JPEG thumbnail at 1600px,
// else the file) and served by a signed link. drive-photos files the
// copies.

/** The Drive file behind a CLOZR Drive photo link (drive-photos.ts drivePhotoUrl), else null. */
export function drivePhotoId(url: string | null | undefined): string | null {
  const m = /^https:\/\/lh3\.googleusercontent\.com\/d\/([A-Za-z0-9_-]{10,})(?:=|$)/.exec((url ?? '').trim());
  return m ? m[1] : null;
}

/** Where the copy of a private Drive photo lives in deal-files: one object per file, so the next run reuses it. */
export const driveCopyPath = (workspaceId: number, dealId: number, fileId: string) =>
  `ws/${workspaceId}/deals/${dealId}/compr-drive-${fileId}.jpg`;

/** Drive's thumbnailLink (`...=s220`) at a wide width. A link with no size token gets one. */
export function thumbnailAt(link: string, px = 1600): string {
  const size = /=s\d+(?:-[a-z0-9-]*)?$/i;
  return size.test(link) ? link.replace(size, `=s${px}`) : `${link}=s${px}`;
}

// deno-lint-ignore no-explicit-any
type Admin = any;

export const SIGNED_TTL_S = 60 * 60 * 24 * 400;
const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const WIDE = 8;

/** One anonymous GET says whether a server can open the link (a public Drive file answers image bytes). */
export async function opensAnonymously(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    const ok = res.ok && (res.headers.get('content-type') ?? '').startsWith('image/');
    await res.body?.cancel().catch(() => {});
    return ok;
  } catch {
    return false;
  }
}

/** Copy one Drive file into deal-files (Drive's JPEG thumbnail, else the file itself) and sign the copy. Reuses a copy already there. */
export async function copyDrivePhoto(admin: Admin, token: string, workspaceId: number, dealId: number, fileId: string): Promise<string | null> {
  const bucket = admin.storage.from('deal-files');
  const path = driveCopyPath(workspaceId, dealId, fileId);
  const have = await bucket.createSignedUrl(path, SIGNED_TTL_S);
  if (have.data?.signedUrl) return have.data.signedUrl;
  const auth = { Authorization: `Bearer ${token}` };
  const metaRes = await fetch(`${DRIVE_API}/${encodeURIComponent(fileId)}?fields=thumbnailLink,mimeType&supportsAllDrives=true`, { headers: auth, signal: AbortSignal.timeout(10_000) });
  if (!metaRes.ok) return null;
  const meta = await metaRes.json() as { thumbnailLink?: string; mimeType?: string };
  const tries = [
    ...(meta.thumbnailLink ? [thumbnailAt(meta.thumbnailLink)] : []),
    // Drive's thumbnail is a JPEG even for an iPhone HEIC; the raw file is the fallback.
    `${DRIVE_API}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
  ];
  for (const url of tries) {
    const res = await fetch(url, { headers: auth, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    const type = res?.headers.get('content-type') ?? '';
    if (!res?.ok || !type.startsWith('image/')) { await res?.body?.cancel().catch(() => {}); continue; }
    const up = await bucket.upload(path, new Uint8Array(await res.arrayBuffer()), { contentType: type, upsert: true });
    if (up.error) return null;
    const signed = await bucket.createSignedUrl(path, SIGNED_TTL_S);
    return signed.data?.signedUrl ?? null;
  }
  return null;
}

/**
 * Each Drive photo (lh3 link) among `photos`, up to `cap`, swapped for its
 * signed copy, eight at a time until `budgetMs` runs out. Fail-open: a photo
 * that cannot be copied keeps its link.
 */
export async function copyDrivePhotos<T extends { url: string }>(
  admin: Admin, token: string, workspaceId: number, dealId: number, photos: T[], opts: { cap: number; budgetMs: number },
): Promise<{ photos: T[]; copied: number; drive: number }> {
  const todo = photos.flatMap((p, i) => (drivePhotoId(p.url) ? [i] : [])).slice(0, opts.cap);
  const out = [...photos];
  const deadline = Date.now() + opts.budgetMs;
  let next = 0;
  let copied = 0;
  const worker = async () => {
    while (next < todo.length && Date.now() < deadline) {
      const i = todo[next++];
      const url = await copyDrivePhoto(admin, token, workspaceId, dealId, drivePhotoId(photos[i].url)!).catch(() => null);
      if (url) { out[i] = { ...photos[i], url }; copied++; }
    }
  };
  await Promise.all(Array.from({ length: WIDE }, worker));
  return { photos: out, copied, drive: todo.length };
}
