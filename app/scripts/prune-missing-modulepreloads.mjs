import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../dist/client', import.meta.url));
const origin = 'https://clozr.invalid';
let removed = 0;

// vinext can emit preload hints for chunks missing from the static export.
// Check the finished export so valid preload hints and imports stay intact.
for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.html')) continue;
  const file = join(entry.parentPath, entry.name);
  const html = readFileSync(file, 'utf8');
  const clean = html.replace(/<link\b(?=[^>]*\srel=(["'])modulepreload\1)[^>]*>/gi, (tag) => {
    const href = /\shref=(["'])([^"']+)\1/i.exec(tag)?.[2];
    if (!href?.startsWith('/_next/static/')) return tag;
    const { pathname } = new URL(href, origin);
    if (!pathname.startsWith('/_next/static/') || existsSync(join(root, pathname))) return tag;
    removed += 1;
    return '';
  });
  if (clean !== html) writeFileSync(file, clean);
}

console.log(`Removed ${removed} preload hints for missing static chunks.`);
