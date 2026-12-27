import { sites } from '@openai/sites-vite-plugin';
import tailwindcss from '@tailwindcss/postcss';
import vinext from 'vinext';
import { defineConfig } from 'vite';
import { writeFileSync } from 'node:fs';
import hostingConfig from './.openai/hosting.json';

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  '00000000-0000-4000-8000-000000000000';

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === 'seatbelt';

/**
 * The Google Places key, resolved at build time.
 *
 * Only `NEXT_PUBLIC_`-prefixed variables are inlined into browser code, and
 * that is the one prefix Vercel refuses on a variable marked Sensitive — so a
 * project can easily end up holding this under the other name. Both are read
 * here and pinned to the name the client actually looks for, which means the
 * key works whichever way it was added and there is nothing to get right in
 * the dashboard.
 *
 * Public by construction either way: it goes to Google from the visitor's own
 * browser, so the website restriction on the key is what protects it.
 */
const placesKey =
  process.env.NEXT_PUBLIC_GOOGLE_PLACES_KEY || process.env.NEXT_GOOGLE_PLACES_KEY || '';

/**
 * This build's stamp (lib/build-version): the commit Vercel (or Cloudflare Workers Builds) built. It goes into
 * the bundle and into public/version.json, which an open tab reads to see
 * whether the site has moved past it. Unset locally, so nothing is written.
 */
const build = process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID || process.env.WORKERS_CI_COMMIT_SHA || '';
if (build) writeFileSync(new URL('./public/version.json', import.meta.url), JSON.stringify({ build }) + '\n');

const localBindingConfig = {
  main: 'vinext/server/app-router-entry',
  compatibility_flags: ['nodejs_compat'],
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: 'site-creator-d1',
          database_id: SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: 'site-creator-r2',
        },
      ]
    : [],
};

export default defineConfig(async () => {
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= 'false';
  process.env.WRANGLER_LOG_PATH ??= '.wrangler/logs';
  process.env.MINIFLARE_REGISTRY_PATH ??= '.wrangler/registry';

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import('@cloudflare/vite-plugin');

  return {
    css: { postcss: { plugins: [tailwindcss()] } },
    define: {
      'process.env.NEXT_PUBLIC_GOOGLE_PLACES_KEY': JSON.stringify(placesKey),
      'process.env.CLOZR_BUILD': JSON.stringify(build),
    },
    server: isCodexSeatbeltSandbox
      ? { watch: { useFsEvents: false, usePolling: true } }
      : undefined,
    plugins: [
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: 'rsc', childEnvironments: ['ssr'] },
        config: localBindingConfig,
      }),
    ],
  };
});
