import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startRun } from '../server/agents/team.ts';
import { OWNER } from '../server/core.ts';
import { OPS } from '../server/ops.ts';
import { KEY, world } from './helpers.ts';

const run = (name: string, w: ReturnType<typeof world>, i: unknown) => {
  const o = OPS.find(x => x.name === name)!;
  return o.run(w.c, OWNER, o.input.parse(i)) as Promise<{ id: string; key: string }>;
};
const program = (dir: string, token: string) =>
  new StdioClientTransport({
    command: process.execPath,
    args: [join(import.meta.dirname, '..', 'server', 'mcp-stdio.ts')],
    env: { ...(process.env as Record<string, string>), SMM_DATA: dir, SMM_TOKEN: token, SMM_MASTER_KEY: KEY.toString('base64') },
    stderr: 'ignore',
  });

test('an AI app that starts the bridge program can do the waiting tasks, and stops at once when revoked', async () => {
  const w = world();
  w.account('simulated');
  startRun(w.c, OWNER, w.brand.id, { topic: 'Password managers' });
  const { teamTick } = await import('../server/agents/team.ts');
  await teamTick(w.c);
  const t = await run('token_create', w, { name: 'Claude Desktop', brandId: w.brand.id }),
    client = new Client({ name: 'test', version: '1' });
  await client.connect(program(w.dir, t.key));
  const call = async (name: string, a: object = {}) => {
    const r = await client.callTool({ name, arguments: a as Record<string, unknown> });
    return { bad: !!r.isError, text: (r.content as { text: string }[])[0]!.text };
  };
  try {
    const names = (await client.listTools()).tools.map(x => x.name);
    assert.ok(names.includes('ai_task_next'));
    assert.ok(!names.some(n => /approve|publish|schedule|token/.test(n)), names.join());
    const task = JSON.parse((await call('ai_task_next')).text).task;
    assert.equal(task.kind, 'strategy');
    assert.ok(task.resultSchema);
    assert.equal((await call('ai_task_submit', { id: task.id, result: { angle: 'x' } })).bad, true);
    assert.equal(
      (
        await call('ai_task_submit', {
          id: task.id,
          result: { angle: 'Start with one account', audience: 'Small shops', goal: 'Trust', format: 'text' },
        })
      ).bad,
      false,
    );
    await run('token_revoke', w, { id: t.id });
    const after = await call('brands_list');
    assert.equal(after.bad, true);
    assert.match(after.text, /revoked|stopped/i);
  } finally {
    await client.close();
    w.close();
  }
});
test('the bridge program refuses a wrong key', async () => {
  const w = world(),
    client = new Client({ name: 'test', version: '1' });
  await assert.rejects(client.connect(program(w.dir, 'smm_wrong')));
  await client.close();
  w.close();
});
