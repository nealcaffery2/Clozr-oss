import postgres from "npm:postgres@3.4.7";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { ALLOW_HEADERS, corsFor, HARDENING, jsonWith } from "../_shared/security.ts";
import { object, RequestError, run } from "./data.ts";
import { mcp } from "./mcp.ts";

const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, {
  max: 1,
  prepare: false,
  idle_timeout: 10,
  connect_timeout: 5,
  fetch_types: false,
});
const projectUrl = Deno.env.get("SUPABASE_URL")!;
const auth = createClient(projectUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const keyFormat = /^clz_pat_[a-f0-9]{64}$/;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const hash = async (key: string) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))));

async function body(req: Request) {
  const maxBytes = 64 * 1024;
  const reader = req.body?.getReader();
  if (!reader) throw new RequestError("A JSON request body is required.");
  const decoder = new TextDecoder();
  let size = 0;
  let raw = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new RequestError("Request exceeds 64 KiB.", 413);
    }
    raw += decoder.decode(value, { stream: true });
  }
  try {
    return object(JSON.parse(raw + decoder.decode()));
  } catch {
    throw new RequestError("Expected a JSON object.");
  }
}

Deno.serve({ port: Number(Deno.env.get("PORT") ?? 8000) }, async (req) => {
  const cors = corsFor(req, {
    methods: "GET, POST, DELETE, OPTIONS",
    headers: ALLOW_HEADERS + ", mcp-protocol-version, mcp-method, mcp-name",
  });
  const json = jsonWith(cors);
  const path = new URL(req.url).pathname.replace(/^.*?\/clozr-api(?:\/|$)/, "").replace(/\/$/, "");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, ...HARDENING } });
  if (
    path === "mcp" && req.headers.has("origin") &&
    cors["Access-Control-Allow-Origin"] !== req.headers.get("origin")
  ) {
    return json({ error: "Origin is unavailable." }, 403);
  }

  const token = req.headers.get("authorization")?.match(/^Bearer ([^ ]+)$/i)?.[1];
  if (!token) return json({ error: "A bearer credential is required." }, 401);

  try {
    if (path === "keys") {
      if (keyFormat.test(token)) return json({ error: "Sign in to manage API keys." }, 403);
      const { data: { user }, error } = await auth.auth.getUser(token);
      if (error || !user) return json({ error: "Sign in to manage API keys." }, 401);
      if (req.method === "POST" && user.factors?.some(({ status }) => status === "verified")) {
        const { data: assurance, error: assuranceError } = await auth.auth.mfa.getAuthenticatorAssuranceLevel(
          token,
        );
        if (assuranceError || assurance.currentLevel !== "aal2") {
          return json({ error: "Complete two-factor sign-in to create an API key." }, 403);
        }
      }
      const id = user.id;
      const [access] = await db`select 1 from public.personal_api_access where user_id = ${id}`;
      if (!access) {
        return json({ error: "API access is unavailable for this account.", code: "api_access_unavailable" }, 403);
      }
      if (req.method === "GET") {
        return json(
          await db`select id, label, created_at, expires_at from public.personal_api_keys
          where user_id = ${id} and expires_at > now() and revoked_at is null order by created_at desc`,
        );
      }
      if (req.method === "DELETE") {
        const { id: keyId } = await body(req);
        if (typeof keyId !== "string" || !uuid.test(keyId)) throw new RequestError("Invalid key ID.");
        await db`update public.personal_api_keys set revoked_at = now()
          where id = ${keyId} and user_id = ${id} and revoked_at is null`;
        return json({ ok: true });
      }
      if (req.method === "POST") {
        const input = await body(req);
        const label = typeof input.label === "string" ? input.label.trim() : "";
        if (!label || label.length > 80) throw new RequestError("Enter a name up to 80 characters.");
        const key = "clz_pat_" + hex(crypto.getRandomValues(new Uint8Array(32)));
        const digest = await hash(key);
        const created = await db.begin(async (tx) => {
          await tx`select pg_advisory_xact_lock(hashtextextended(${id}, 550))`;
          const [member] = await tx`select 1 from public.workspace_members where user_id = ${id} limit 1`;
          if (!member) throw new RequestError("A Clozr workspace membership is required.", 403);
          const [{ count }] = await tx`select count(*)::int as count from public.personal_api_keys
            where user_id = ${id} and expires_at > now() and revoked_at is null`;
          if (count >= 10) throw new RequestError("Revoke an active key before creating another.", 409);
          const [row] = await tx`insert into public.personal_api_keys (user_id, label, key_hash)
            values (${id}, ${label}, ${digest}) returning id, label, created_at, expires_at`;
          return row;
        });
        return json({ ...created, key }, 201);
      }
      return json({ error: "Method not allowed." }, 405);
    }

    if (path !== "v1" && path !== "mcp") return json({ error: "Route unavailable." }, 404);
    if (!keyFormat.test(token)) return json({ error: "A Clozr personal API key is required." }, 401);
    const digest = await hash(token);
    const [key] = await db`select k.id, k.user_id from public.personal_api_keys k
      join auth.users u on u.id = k.user_id
      join public.personal_api_access a on a.user_id = k.user_id
      where k.key_hash = ${digest} and k.revoked_at is null and k.expires_at > now()
        and (u.banned_until is null or u.banned_until <= now())
        and exists (select 1 from public.workspace_members m where m.user_id = k.user_id)`;
    if (!key) return json({ error: "This API key is unavailable." }, 401);
    if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
    const message = await body(req);
    const [{ rate }] = await db`select public.rate_limit_hit(${"clozr-api:" + key.id}, 120, 60) as rate`;
    if (!rate.allowed) {
      return new Response(JSON.stringify({ error: "Too many requests." }), {
        status: 429,
        headers: {
          ...cors,
          ...HARDENING,
          "Content-Type": "application/json",
          "Retry-After": String(rate.reset_seconds),
        },
      });
    }

    const execute = async (operation: unknown, input: Record<string, unknown>) => {
      const result = await db.begin(async (tx) => {
        await tx`set local statement_timeout = '6s'`;
        await tx`set local lock_timeout = '2s'`;
        await tx`set local search_path to public, extensions`;
        await tx`set local role authenticated`;
        await tx`select set_config('request.jwt.claims', ${
          JSON.stringify({ sub: key.user_id, role: "authenticated", aal: "aal1" })
        }, true)`;
        return await run(tx, operation, input);
      });
      if (operation !== "file") return result;

      // Only sign the exact object the caller's own Storage SELECT policy exposed.
      const { bucket, path } = result as { bucket: string; path: string };
      const storage = createClient(projectUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
        auth: { persistSession: false, autoRefreshToken: false },
      }).storage;
      const { data, error } = await storage.from(bucket).createSignedUrl(path, 60);
      if (error) throw new RequestError("Clozr could not create a file download link.", 502);
      return { url: data.signedUrl, expires_in: 60 };
    };

    if (path === "mcp") return await mcp(message, execute, json, cors);
    return json({ data: await execute(message.operation, message) });
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : "";
    if (code === "42501") return json({ error: "Your Clozr role does not allow this operation." }, 403);
    if (typeof code === "string" && /^(22|23|42703|42883)/.test(code)) {
      return json({ error: "The requested fields, values, or operation are invalid for this table." }, 400);
    }
    console.error("clozr-api failed", code);
    return json({ error: "Clozr could not complete the request." }, 500);
  }
});
