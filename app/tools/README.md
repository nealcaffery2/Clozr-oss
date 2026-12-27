# tools

Pure-logic tests live here (`npx tsx tools/<name>.test.ts`), plus:

- `theme-codemod.mjs`: moves inline neutral hex literals onto the theme tokens
  (`var(--token, #literal)`) so dark mode reaches generated screens. Run it on
  your files before a PR: `node tools/theme-codemod.mjs app/components/people`
  (files or folders; prints a count per file; idempotent).
  `node tools/theme-codemod.mjs --check <paths>` lists files still carrying
  neutral literals. Brand, status and heat fills are left alone; a block
  painted with a brand colour is left whole so white text on it stays white;
  add `theme:keep` to a line to skip it. The header comment has the rules.
- `help-shots.mjs`: takes the Help center's pictures (the guides in
  `lib/help-guides.ts`) from the `/demo` sample workspace, with the thing to
  press ringed, into `public/help`. With `pnpm dev` up:
  `node tools/help-shots.mjs` (all), `--only inbox,deals` (some), `--views
  desk` or `phone`, `--base http://localhost:3217`. The list of pictures is
  `help-shots.spec.mjs`; `--dump` prints the controls on screen for writing a
  new one. When a button is renamed or a screen is redrawn, fix the guide's
  words and retake its picture; `npx tsx tools/help-guides.test.ts` checks
  every guide's pictures exist and that plain words find the right guide.
