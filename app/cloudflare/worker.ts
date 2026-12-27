// Cloudflare Workers host for the static export (dist/client). vercel.json stays
// the single source of hosting rules; this applies its redirects, rewrites and
// headers the way Vercel does: redirects first, then files, then rewrites.
import hosting from '../vercel.json';

type Rule = { source: string; destination: string; has?: { type: string; key: string; value?: string }[]; permanent?: boolean };
type Env = { ASSETS: { fetch: (req: Request) => Promise<Response> } };

// Vercel sources are path-to-regexp: `:name+`, `:name*`, `:name`, plus raw regex groups.
const pattern = (source: string) =>
  new RegExp('^' + source
    .replace(/:(\w+)\+/g, '(?<$1>.+)')
    .replace(/:(\w+)\*/g, '(?<$1>.*)')
    .replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$');

const compile = (rules: Rule[]) => rules.map((r) => ({ ...r, re: pattern(r.source) }));
const redirects = compile(hosting.redirects as Rule[]);
const rewrites = compile(hosting.rewrites as Rule[]);
const headers = hosting.headers.map((h) => ({ re: new RegExp('^' + h.source + '$'), headers: h.headers }));

/** Destination for the first rule that matches, with `:name` filled from path and query groups. */
function match(rules: ReturnType<typeof compile>, url: URL): { rule: Rule; to: string } | null {
  for (const rule of rules) {
    const m = rule.re.exec(url.pathname);
    if (!m) continue;
    const groups: Record<string, string> = { ...m.groups };
    const ok = (rule.has ?? []).every((h) => {
      const v = h.type === 'query' ? url.searchParams.get(h.key) : null;
      if (v === null) return false;
      if (!h.value) return true;
      const hm = new RegExp('^(?:' + h.value + ')$').exec(v);
      Object.assign(groups, hm?.groups);
      return !!hm;
    });
    if (!ok) continue;
    return { rule, to: rule.destination.replace(/:(\w+)/g, (s, k) => groups[k] ?? s) };
  }
  return null;
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const redirect = match(redirects, url);
  if (redirect) {
    const to = new URL(redirect.to, url);
    to.search = url.search;
    return Response.redirect(to.toString(), redirect.rule.permanent ? 308 : 307);
  }
  const file = await env.ASSETS.fetch(request);
  if (file.status !== 404) return file;
  const rewrite = match(rewrites, url);
  if (!rewrite) return file;
  const to = new URL(rewrite.to, url);
  to.search = url.search;
  // External rewrites (the Google OAuth callback) are proxied; internal ones serve that page.
  return to.origin === url.origin ? env.ASSETS.fetch(new Request(to, request)) : fetch(new Request(to, request));
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const res = await route(request, env);
    const out = new Response(res.body, res);
    const path = new URL(request.url).pathname;
    for (const h of headers) if (h.re.test(path)) for (const { key, value } of h.headers) out.headers.set(key, value);
    return out;
  },
};

export default worker;
