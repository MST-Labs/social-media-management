// For AI apps that start a program instead of opening an address. Needs SMM_TOKEN. Does no background work.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { actorForKey } from './app.ts';
import { createCore } from './core.ts';
import { dataDir as defaultData, loadEnv } from './env.ts';
import { mcpServer } from './mcp.ts';
import { ADAPTERS } from './networks/index.ts';
import { Vault } from './vault.ts';

loadEnv();
const dataDir = defaultData(),
  c = createCore({ dataDir, vault: Vault.load(dataDir), adapters: ADAPTERS }),
  key = process.env.SMM_TOKEN ?? '',
  a = actorForKey(c, key);
if (!a) {
  console.error('SMM_TOKEN is missing or was revoked. Create a connection in Social Media Management under "Connect AI".');
  process.exit(1);
}
await mcpServer(c, a, () => actorForKey(c, key)).connect(new StdioServerTransport());
