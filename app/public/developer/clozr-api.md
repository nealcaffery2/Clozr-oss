# Clozr API and MCP

In Clozr, open **Settings → Workspace → Integrations → Personal API and MCP keys**. Create a key named for the client that will use it. Copy it into that client's secret store as `CLOZR_API_KEY`. The key is shown once and expires in 90 days. Revoke it from the same panel.

Personal API access is enabled per Clozr account. Data permissions follow the Clozr account that issued the key, including workspace membership and row-level restrictions. Removing someone's workspace membership removes their access to that workspace. Key management requires a normal Clozr sign-in.

## Claude Code

Add the entry below to `.mcp.json` in the project where you use Claude Code. Set `CLOZR_API_KEY` in the environment that starts Claude.

```json
{
  "mcpServers": {
    "clozr": {
      "type": "http",
      "url": "https://yourprojectref00000.supabase.co/functions/v1/clozr-api/mcp",
      "headers": { "Authorization": "Bearer ${CLOZR_API_KEY}" }
    }
  }
}
```

[Claude Code MCP setup](https://code.claude.com/docs/en/mcp)

## Codex

Add this to the Codex `config.toml` and set `CLOZR_API_KEY` in the environment that starts Codex.

```toml
[mcp_servers.clozr]
url = "https://yourprojectref00000.supabase.co/functions/v1/clozr-api/mcp"
bearer_token_env_var = "CLOZR_API_KEY"
```

[Codex MCP setup](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

## Claude Desktop and local model hosts

For a host with Streamable HTTP and custom headers, use the same MCP URL and bearer header. Claude Desktop can use the stdio setup below from its local MCP configuration. For a stdio-only host, save [clozr-mcp.mjs](https://your-clozr-site.example.com/developer/clozr-mcp.mjs) locally, set `CLOZR_API_KEY` in the host environment, and add this MCP server. The model host needs MCP tool support. The bridge uses Node.js 20+ and has no dependencies.

```json
{
  "mcpServers": {
    "clozr": {
      "command": "node",
      "args": ["/absolute/path/to/clozr-mcp.mjs"]
    }
  }
}
```

## HTTP API

Send JSON to `POST https://yourprojectref00000.supabase.co/functions/v1/clozr-api/v1` with `Authorization: Bearer <key>` and `Content-Type: application/json`. Successful requests return `{"data":...}`.

| Operation | JSON fields |
| --- | --- |
| `tables` | Lists available tables and views and their primary keys. |
| `columns` | `table` |
| `read` | `table`, optional `columns`, `eq`, `contains`, `order`, `desc`, `limit` (1–100, default 25), `offset` |
| `file` | `bucket`, `path`. Returns a download URL valid for 60 seconds. |
| `insert` | `table`, `data`, optional returned `columns` |
| `update` | `table`, `eq` with all primary-key fields, `data`, optional returned `columns` |
| `delete` | `table`, `eq` with all primary-key fields. Returns the number of rows deleted. |

The table catalog lists public tables with row-level security and public views that enforce the caller's permissions. The API covers records and data stored in those tables. Use the file operation for attachments stored in Clozr. Externally hosted files and app actions such as calls or sending a text use separate systems. Database triggers still run for writes.

```sh
curl 'https://yourprojectref00000.supabase.co/functions/v1/clozr-api/v1' \
  -H "Authorization: Bearer $CLOZR_API_KEY" \
  -H 'Content-Type: application/json' \
  --data '{"operation":"read","table":"deals","columns":["id"],"order":"id","desc":true,"limit":10}'
```

MCP offers the same operations as `clozr_tables`, `clozr_columns`, `clozr_read`, `clozr_file`, `clozr_insert`, `clozr_update`, and `clozr_delete`.
