import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../skills/xhs-skill/scripts/review_publish_payload.mjs', import.meta.url));

// 跑一次审核，返回假的 OpenAI 收到的请求
async function received(args, policy) {
  const bodies = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    bodies.push(body);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: '{"decision":"pass","risk_score":0}' } }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'xhs-review-'));
  try {
    const input = path.join(dir, 'payload.json');
    await writeFile(input, JSON.stringify({ topic: '测试', post: { title: '还没发布的标题', body: '还没发布的正文' } }));
    if (policy) {
      const file = path.join(dir, 'policy.json');
      await writeFile(file, JSON.stringify(policy));
      args = [...args, '--policy', file];
    }
    const child = spawn(process.execPath, [SCRIPT, '--in', input, ...args], {
      env: { ...process.env, OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    await once(child, 'close');
    return { bodies, ai: JSON.parse(out).layers.ai_layer };
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('环境里有 key 也不外发，除非明确选了 openai', async () => {
  for (const args of [[], ['--ai-provider', 'none'], ['--ai-provider', 'auto']]) {
    const { bodies, ai } = await received(args);
    assert.equal(bodies.length, 0, args.join(' '));
    assert.equal(ai.used, false);
  }
  assert.equal((await received([], { ai: { provider: 'auto' } })).bodies.length, 0);
});

test('明确选了 openai 才发', async () => {
  const { bodies } = await received(['--ai-provider', 'openai']);
  assert.equal(bodies.length, 1);
  assert.match(bodies[0], /还没发布的正文/);
  assert.equal((await received([], { ai: { provider: 'openai' } })).bodies.length, 1);
});
