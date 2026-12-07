import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));

test('the MCP server lists ask_notes and fails clearly without keys (no network calls)', async () => {
  const env = { ...process.env, NOTES_SKIP_DOTENV: '1' };
  for (const k of ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) delete env[k];
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(here, '../src/mcp-server.js')], env });
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name), ['ask_notes']);
    assert.ok(tools[0].inputSchema.properties.question);
    const res = await client.callTool({ name: 'ask_notes', arguments: { question: 'How long is the Meta dedup window?' } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /Missing OPENROUTER_API_KEY/);
  } finally {
    await client.close();
  }
});
