# CLOZR

Notes for AI coding assistants working in this repository. To set up an install
for someone, follow [SETUP-WITH-AI.md](SETUP-WITH-AI.md) instead.

The app lives in `app/`: a Next.js static export built with vinext, on Supabase
(Postgres, Auth, Storage, Deno edge functions). There is no application server.

## Commands

Run from `app/`.

| Command | Use |
| --- | --- |
| `pnpm install` | install; pnpm 10, Node 22.13 or newer |
| `pnpm dev` | http://localhost:3000/demo runs on sample data with no backend |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | run all three before a pull request |
| `npx tsx tools/<name>.test.ts` | one pure-logic test |
| `pnpm migrate:dry-run`, `pnpm migrate` | database migrations |
| `pnpm cf:deploy` | build and deploy to Cloudflare Workers ([app/CLOUDFLARE.md](app/CLOUDFLARE.md)) |

## Where things are

- `app/app/clozr/`: the shell, state (`useClozr.ts`) and screens.
- `app/components/`, `app/lib/`: shared UI, data access and business rules.
- `app/supabase/functions/`: edge functions. Shared code is in `_shared/`, and
  some of it is imported by the browser too.
- `app/supabase/migrations/`: numbered SQL and a README that lists every file.
- `app/lib/clozr-data.ts`: the sample data `/demo` shows. All of it is made up;
  keep it that way.

## Security rules

- The browser holds only the publishable key. Row-level security is the
  boundary, so a new table needs RLS and policies in the same migration.
- An edge function resolves the workspace from the caller's membership, never
  from the request body. Use `_shared/security.ts`.
- Never commit a key, a real customer record or a real phone number. Tests use
  `555-01xx` numbers and `example.com` addresses.

## Database migrations

- One new file per change: `app/supabase/migrations/NNN_name.sql`, next number,
  safe to run twice, plus a row in that folder's README. Never edit a file that
  has been applied; write a new one.
- With `CLOZR_DEPLOY` set to `true` in the repository's Actions variables,
  merging to `main` applies migrations and deploys functions. Let both finish
  before you deploy a frontend that needs them.

## Writing for people

Anything an AI agent in the app writes or says follows
`app/supabase/functions/_shared/no-ai-slop.ts`. A prompt that writes for a person
appends `WRITING_RULE`. Texts and emails to sellers, buyers or leads also carry
`MESSAGE_RULES` and pass `slopFindings()` before they send. Call prompts get
`SPOKEN_RULES`. No em dashes in product copy.

## Interface changes

`app/DESIGN.md` is the authority for color, type, spacing, radius and copy. Look
at the result at desktop and phone width before you call it done, and put the
screenshots in the pull request. Every input has a visible label, every icon
button has a name, and every screen has loading, empty and error states.

## Texting and opt-outs

Suppression, opt-out and quiet-hours checks run before anything sends. Do not
remove or go around them.
