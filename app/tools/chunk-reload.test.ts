// No automatic reload while someone is on the phone.
// Run: npx tsx tools/chunk-reload.test.ts
import { CHUNK_RELOAD_SCRIPT, reloadForNewDeploy, setOnCall } from '../lib/chunk-reload';

let failed = 0;
const eq = (label: string, got: unknown, exp: unknown) => {
  const pass = JSON.stringify(got) === JSON.stringify(exp);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${pass ? '' : `  got ${JSON.stringify(got)} expected ${JSON.stringify(exp)}`}`);
  if (!pass) failed++;
};

let reloads = 0;
const store = new Map<string, string>();
const g = globalThis as unknown as Record<string, unknown>;
g.window = { sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }, location: { reload: () => { reloads++; } } };

setOnCall(true);
eq('on a call: no reload', reloadForNewDeploy(), false);
eq('on a call: reload count', reloads, 0);
setOnCall(false);
eq('off the call: reloads', reloadForNewDeploy(), true);
eq('off the call: reload count', reloads, 1);
eq('inline script checks the call flag', CHUNK_RELOAD_SCRIPT.includes('window[C]===true'), true);

if (failed) { console.log(`${failed} failed`); process.exit(1); }
