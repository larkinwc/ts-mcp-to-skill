import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

async function configFile(t: TestContext, contents: string) {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-doctor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = path.join(dir, 'config.json');
  await writeFile(config, contents);
  return config;
}

function cli(...args: string[]) {
  const { promise, resolve } = Promise.withResolvers<{
    status: number | string; stdout: string; stderr: string;
  }>();
  execFile(process.execPath, ['--import', 'tsx', 'src/index.ts', ...args], {
    timeout: 10_000,
    env: { ...process.env, MCP_DOCTOR_UNSET: undefined },
  }, (error, stdout, stderr) => {
    resolve({ status: error ? error.code ?? -1 : 0, stdout, stderr });
  });
  return promise;
}

test('doctor reports bad JSON without leaking the parser excerpt', async (t) => {
  const config = await configFile(t, '{"token": confidential-value}');
  const result = await cli('doctor', '--config', config, '--json');
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /confidential/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, false);
  assert.equal(report.checks[0].check, 'config');
});

test('doctor continues after failed checks without printing credentials or child stderr', async (t) => {
  const config = await configFile(t, JSON.stringify({
    mcpServers: {
      missing: { command: process.execPath, env: { TOKEN: '${MCP_DOCTOR_UNSET}' } },
      unavailable: { command: 'mcp-doctor-missing-executable' },
      noisy: {
        command: process.execPath,
        args: ['-e', 'console.error(process.env.TOKEN); process.exitCode = 1'],
        env: { TOKEN: 'confidential-child-output' },
      },
      healthy: {
        command: process.execPath,
        args: ['--import', 'tsx', path.resolve('tests/fixtures/stdio-server.ts')],
      },
    },
  }));
  const result = await cli('doctor', '--config', config, '--all', '--json');
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout + result.stderr, /confidential/);
  assert.match(result.stdout, /MCP_DOCTOR_UNSET/);
  const { ok, checks } = JSON.parse(result.stdout);
  assert.equal(ok, false);
  assert.deepEqual(checks.filter((c: { ok: boolean }) => !c.ok)
    .map((c: { server: string; check: string }) => [c.server, c.check]), [
    ['missing', 'environment'], ['unavailable', 'executable'], ['noisy', 'connection'],
  ]);
  assert.equal(checks.find((c: { server: string; toolCount?: number }) =>
    c.server === 'healthy' && c.toolCount !== undefined).toolCount, 1);
});

test('doctor checks HTTP authorization and lists tools without calling any', async (t) => {
  const app = createMcpExpressApp();
  const methods = new Set<string>();
  app.post('/mcp', async (request, response) => {
    methods.add(request.body.method);
    if (request.header('authorization') !== 'Bearer confidential-valid') {
      response.status(403).send('confidential-response');
      return;
    }
    const server = new McpServer({ name: 'doctor-test', version: '1.0.0' });
    server.registerTool('ping', {}, async () => ({ content: [{ type: 'text', text: 'pong' }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    response.on('close', () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(request, response, request.body);
  });
  const http = app.listen(0, '127.0.0.1');
  t.after(() => http[Symbol.asyncDispose]());
  await once(http, 'listening');
  const { port } = http.address() as AddressInfo;
  const remote = (token: string) => ({
    type: 'http', url: `http://127.0.0.1:${port}/mcp`, auth: { type: 'bearer', token },
  });
  const config = await configFile(t, JSON.stringify({
    mcpServers: { denied: remote('confidential-invalid'), allowed: remote('confidential-valid') },
  }));
  const denied = await cli('doctor', '--config', config, '--server', 'denied');
  assert.equal(denied.status, 1);
  assert.match(denied.stdout, /FAIL .*auth/);
  assert.doesNotMatch(denied.stdout + denied.stderr, /confidential/);
  const allowed = await cli('doctor', '--config', config, '--server', 'allowed');
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.doesNotMatch(allowed.stdout + allowed.stderr, /confidential/);
  assert.ok(methods.has('tools/list'));
  assert.ok(!methods.has('tools/call'));
});

test('wizard refuses piped input instead of treating it as confirmation', async () => {
  const result = await cli('wizard');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /interactive terminal/);
});
