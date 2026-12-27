import assert from "node:assert/strict";
import { PGlite } from "npm:@electric-sql/pglite@0.6.1";
import { PGLiteSocketServer } from "npm:@electric-sql/pglite-socket@0.3.1";

Deno.test("personal tokens give HTTP and MCP the same member permissions", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const pg = await PGlite.create();
  await pg.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema extensions;
    create schema storage;
    grant usage on schema storage to authenticated;
    create table storage.objects (bucket_id text, name text, owner uuid);
    insert into storage.objects values ('deal-files','1/example.pdf','${id}'), ('deal-files','2/example.pdf','${other}');
    alter table storage.objects enable row level security;
    grant select on storage.objects to authenticated;
    create table auth.users (id uuid primary key, banned_until timestamptz);
    create function auth.uid() returns uuid language sql stable as
      $$ select (current_setting('request.jwt.claims', true)::jsonb->>'sub')::uuid $$;
    grant usage on schema auth to authenticated;
    create policy file_access on storage.objects to authenticated using (owner = auth.uid());
    insert into auth.users values ('${id}', null), ('${other}', null);
    create table workspace_members (workspace_id bigint, user_id uuid);
    insert into workspace_members values (1, '${id}'), (2, '${other}');
    create table deals (id integer primary key, workspace_id bigint, address text);
    insert into deals values (1, 1, 'Test Oak'), (2, 2, 'Other Workspace');
    alter table deals enable row level security;
    create policy deal_access on deals to authenticated using (workspace_id = case auth.uid()
      when '${id}' then 1 else 2 end);
    grant select, insert, update, delete on deals to authenticated;
    create view elevated_view as select * from deals;
    create view invoker_view with (security_invoker=true) as select * from deals;
    grant select on elevated_view, invoker_view to authenticated;
  `);
  await pg.exec(await Deno.readTextFile(new URL("../../migrations/550_personal_api_keys.sql", import.meta.url)));
  await pg.exec(await Deno.readTextFile(new URL("../../migrations/25_rate_limits.sql", import.meta.url)));
  await pg.exec(`insert into public.personal_api_access values ('${id}'), ('${other}')`);
  const pgServer = new PGLiteSocketServer({ db: pg, port: 55483, host: "127.0.0.1" });
  await pgServer.start();
  const auth = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, (req) => {
    if (new URL(req.url).pathname === "/storage/v1/object/sign/deal-files/1/example.pdf") {
      return Response.json({ signedURL: "/object/sign/deal-files/1/example.pdf?token=fixture" });
    }
    const token = req.headers.get("authorization");
    return token === "Bearer test-session" || token === "Bearer second-session"
      ? Response.json({ id: token === "Bearer test-session" ? id : other })
      : Response.json({ message: "Invalid session" }, { status: 401 });
  });
  const port = 55484;
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "--node-modules-dir=none",
      "--allow-env",
      "--allow-net",
      new URL("./index.ts", import.meta.url).pathname.replace(/^\/(?=[A-Z]:)/i, ""),
    ],
    env: {
      SUPABASE_URL: "http://127.0.0.1:" + auth.addr.port,
      SUPABASE_ANON_KEY: "test-anon-key",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
      SUPABASE_DB_URL: "postgres://postgres:postgres@127.0.0.1:55483/postgres",
      PORT: String(port),
    },
    stdout: "null",
    stderr: "inherit",
  }).spawn();

  const url = "http://127.0.0.1:" + port + "/functions/v1/clozr-api/";
  const call = async (path: string, method: string, token: string, payload?: object) => {
    const response = await fetch(url + path, {
      method,
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const result = await response.json();
    return { status: response.status, json: () => result };
  };
  const api = (key: string, body: object) => call("v1", "POST", key, body);
  const rpc = (key: string, method: string, params: object) =>
    call("mcp", "POST", key, { jsonrpc: "2.0", id: 1, method, params });

  try {
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      try {
        const connection = await Deno.connect({ hostname: "127.0.0.1", port });
        connection.close();
        ready = true;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    assert.ok(ready, "Edge server did not start");

    const creation = await call("keys", "POST", "test-session", { label: "Integration test" });
    assert.equal(creation.status, 201);
    const { key, id: keyId } = await creation.json();
    assert.match(key, /^clz_pat_[0-9a-f]{64}$/);
    assert.equal((await call("keys", "GET", key)).status, 403);
    const issuedKeys = await (await call("keys", "GET", "test-session")).json();
    assert.equal(issuedKeys.length, 1);
    assert.equal(Object.hasOwn(issuedKeys[0], "key"), false);
    assert.equal((await call("keys", "DELETE", "second-session", { id: keyId })).status, 200);

    const catalog = await (await api(key, { operation: "tables" })).json();
    assert.deepEqual(catalog.data.map((row: { name: string }) => row.name), ["deals", "invoker_view"]);
    const query = {
      operation: "read",
      table: "deals",
      columns: ["id", "address"],
      contains: { address: "oak" },
      order: "address",
      desc: true,
    };
    assert.deepEqual((await (await api(key, query)).json()).data, [{ id: 1, address: "Test Oak" }]);
    assert.deepEqual(
      (await (await api(key, { operation: "read", table: "deals", eq: { id: 2 } })).json()).data,
      [],
    );
    assert.equal((await api(key, { operation: "read", table: "elevated_view" })).status, 404);

    const denied = await api(key, {
      operation: "insert",
      table: "deals",
      data: { id: 3, address: "Denied", workspace_id: 2 },
    });
    assert.equal(denied.status, 403);
    const created = await api(key, {
      operation: "insert",
      table: "deals",
      data: { id: 3, address: "Local", workspace_id: 1 },
    });
    assert.equal(created.status, 200);
    const edited = await api(key, {
      operation: "update",
      table: "deals",
      eq: { id: 3 },
      data: { address: "Renamed" },
      columns: ["address"],
    });
    assert.deepEqual((await edited.json()).data, [{ address: "Renamed" }]);
    assert.equal((await api(key, { operation: "delete", table: "deals", eq: { workspace_id: 1 } })).status, 400);
    assert.deepEqual(
      (await (await api(key, { operation: "delete", table: "deals", eq: { id: 3 } })).json()).data,
      { affected: 1 },
    );

    const signed = await api(key, { operation: "file", bucket: "deal-files", path: "1/example.pdf" });
    assert.equal(signed.json().data.expires_in, 60);
    assert.match(signed.json().data.url, /example\.pdf\?token=fixture$/);
    assert.equal((await api(key, { operation: "file", bucket: "deal-files", path: "2/example.pdf" })).status, 404);
    assert.equal(
      (await api(key, { operation: "file", bucket: "deal-files", path: "1/../2/example.pdf" })).status,
      400,
    );

    const hello = await rpc(key, "initialize", { protocolVersion: "2025-11-25" });
    assert.equal((await hello.json()).result.protocolVersion, "2025-11-25");
    const result = await rpc(key, "tools/call", { name: "clozr_read", arguments: query });
    assert.deepEqual(JSON.parse((await result.json()).result.content[0].text), [{ id: 1, address: "Test Oak" }]);

    await call("keys", "DELETE", "test-session", { id: keyId });
    assert.equal((await api(key, query)).status, 401);
  } finally {
    child.kill();
    await child.status;
    await auth.shutdown();
    await pgServer.stop();
    await pg.close();
  }
});
