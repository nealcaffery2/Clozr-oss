# Hosting CLOZR on Cloudflare Workers

CLOZR is a static export. `pnpm build` (vinext) writes it to `dist/client`, and
a small Worker (`cloudflare/worker.ts`) serves those files with the redirects,
rewrites and security headers in `vercel.json`. The same `vercel.json` is what
Vercel reads if you host there, so hosting rules live in one place.

The Worker holds no secrets. Secrets stay in Supabase.

## First deploy

From `app/`:

1. In `vercel.json`, replace `your-project-ref` in the `/oauth/google/callback`
   rewrite with your Supabase project ref.
2. Put the build values in `.env.production.local` (git ignores it):

   ```sh
   NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<your publishable key>
   NEXT_PUBLIC_SITE_URL=https://crm.yourcompany.com
   NEXT_PUBLIC_APP_URL=https://crm.yourcompany.com
   NEXT_PUBLIC_TALKR_API_URL=https://talkr.yourcompany.com
   ```

3. Log in and deploy:

   ```sh
   pnpm install --frozen-lockfile
   npx wrangler login
   pnpm cf:deploy
   ```

The command prints the app's `workers.dev` address. Open `/demo` there to check
it.

## Your own domain

Add the domain to your Cloudflare account, then uncomment `routes` in
`cloudflare/wrangler.jsonc`, put your address in it and run `pnpm cf:deploy`
again.

When the address changes, change these too:

1. Supabase Auth, URL Configuration: Site URL and `https://<address>/auth/callback`
   under Redirect URLs.
2. Edge function secrets: `APP_URL`, `ALLOWED_ORIGINS` and, if you use it,
   `GOOGLE_REDIRECT_URI`.
3. The Vault secret `clozr_app_url`.
4. The redirect URI on your Google OAuth client.
5. `NEXT_PUBLIC_SITE_URL` and `NEXT_PUBLIC_APP_URL`, then build and deploy. They
   are compiled into the bundle, so changing them in the Cloudflare dashboard
   does nothing.
6. Talkr's `WEB_ORIGIN`.

## Later deploys

Apply migrations and deploy edge functions first, then run `pnpm cf:deploy`.
`/version.json` names the build that is live. Set `WORKERS_CI_COMMIT_SHA` to the
commit when you build by hand; Workers Builds sets it for you.

| Command | What it does |
| --- | --- |
| `pnpm cf:build` | builds `dist/client` |
| `pnpm cf:preview` | builds and serves the Worker at http://localhost:8787 |
| `pnpm cf:deploy` | builds and deploys |

Pass `-c cloudflare/wrangler.jsonc` whenever you call wrangler yourself. Without
it, wrangler follows a config the build writes and deploys the wrong Worker.

## Cost

Every page view runs the Worker once. The free Workers plan allows 100,000
requests a day, which is plenty for one team.
