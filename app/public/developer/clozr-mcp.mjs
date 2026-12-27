import { createInterface } from 'node:readline';

const endpoint = process.env.CLOZR_MCP_URL ?? 'https://yourprojectref00000.supabase.co/functions/v1/clozr-api/mcp';
const key = process.env.CLOZR_API_KEY;
if (!key) {
  console.error('Set CLOZR_API_KEY in the MCP host environment.');
  process.exit(1);
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let message;
  try {
    message = JSON.parse(line);
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: line,
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 202) continue;
    if (!response.ok) throw new Error('Clozr MCP returned HTTP ' + response.status);
    process.stdout.write(JSON.stringify(await response.json()) + '\n');
  } catch (error) {
    if (!message || Object.hasOwn(message, 'id')) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32000, message: error.message },
      }) + '\n');
    }
  }
}
