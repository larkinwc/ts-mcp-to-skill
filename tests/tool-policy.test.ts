import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { MCPExecutor } from '../src/executor';
import { introspectMCPServer } from '../src/mcp/client';
import { parseConfigDocument, selectServerConfigs } from '../src/mcp/config';
import { filterTools, withFilters } from '../src/mcp/filter';

const server = {
  name: 'paginated',
  command: process.execPath,
  args: ['--import', 'tsx', path.resolve('tests/fixtures/paginated-server.ts')],
};

test('matches whole names with literal punctuation and applies exclusions last', () => {
  const config = withFilters(server, {
    include: 'read.*.v*, get_**, exact',
    exclude: '*private*, get_unsafe',
  });
  const tools = [
    'read.one.v1', 'read..v', 'read.private.v1', 'readXone.v1', 'unread.one.v1',
    'get_', 'get_unsafe', 'get_public', 'exact', 'exactly', 'Exact',
  ].map((name) => ({ name, inputSchema: {} }));
  const selected = filterTools(config, tools);
  assert.deepEqual(selected.map(({ name }) => name), [
    'read.one.v1', 'read..v', 'get_', 'get_public', 'exact',
  ]);
  assert.deepEqual(filterTools(config, selected), selected);
  assert.deepEqual(filterTools({ ...server, include: [] }, tools), []);
});

test('stored restrictions survive selection and cannot be widened with flags', () => {
  const document = parseConfigDocument({
    mcpServers: {
      remote: {
        type: 'http', url: 'https://example.com/mcp',
        include: ['get_*', 'read_*'], exclude: ['*_private'],
      },
    },
  });
  assert.throws(() => selectServerConfigs(document, { server: 'toString' }), /not found/);
  const [config] = selectServerConfigs(document, { server: 'remote' });
  const narrowed = withFilters(config, { include: 'read_*', exclude: 'read_admin' });
  assert.deepEqual(narrowed.include, ['read_*']);
  assert.deepEqual(narrowed.exclude, ['*_private', 'read_admin']);
  assert.throws(() => withFilters(config, { include: '*' }), /cannot override/);
  assert.throws(() => withFilters(config, { exclude: 'read, ' }), /non-empty/);
  assert.throws(() => parseConfigDocument({ ...server, include: [' '] }), /Invalid/);
});

test('discovery follows opaque cursors even when an entire page is filtered out', async (t) => {
  const config = withFilters(server, { include: 'read_*', exclude: '*_private' });
  const tools = await introspectMCPServer(config);
  assert.deepEqual(tools.map(({ name }) => name), ['read_first', 'read_last']);

  const executor = new MCPExecutor(config);
  t.after(() => executor.close());
  assert.deepEqual(await executor.listTools(), [
    { name: 'read_first', description: 'Run read_first' },
    { name: 'read_last', description: 'Run read_last' },
  ]);
  assert.deepEqual(await executor.describeTool('read_last'), {
    name: 'read_last', description: 'Run read_last', inputSchema: { type: 'object' },
  });
  assert.equal(await executor.describeTool('read_missing'), null);
  assert.deepEqual(await executor.callTool('read_last', {}), [{ type: 'text', text: 'read_last' }]);
});

test('terminates a cyclic tools/list response with a diagnostic', { timeout: 10_000 }, async () => {
  await assert.rejects(
    introspectMCPServer({ ...server, env: { REPEAT_CURSOR: '1' } }),
    /repeated a tools\/list cursor/
  );
});

test('denies filtered descriptions and direct calls before opening a transport', async () => {
  const executor = new MCPExecutor({
    name: 'restricted', command: 'not-a-real-command',
    include: ['read_*'], exclude: ['*_private'],
  });
  await assert.rejects(executor.describeTool('read_private'), /not allowed/);
  await assert.rejects(executor.callTool('read_private', {}), /not allowed/);
  await assert.rejects(executor.callTool('write', {}), /not allowed/);
});

test('exec reports MCP isError results on stderr and exits with failure', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-tool-failure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = path.join(dir, 'config.json');
  await writeFile(config, JSON.stringify({ ...server, include: ['fail'] }));
  const result = spawnSync(process.execPath, [
    '--import', 'tsx', 'src/index.ts', 'exec', '--config', config, '--call', '{"tool":"fail"}',
  ], { encoding: 'utf-8' });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /"fail" failed: Request rejected/);
});
