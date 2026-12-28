import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { encode } from 'gpt-tokenizer/encoding/cl100k_base';
import { analyze } from '../src/analyze';
import { generateSkillMd } from '../src/generator/skill-md';
import { PACKAGE_VERSION } from '../src/version';

test('offline analysis counts filtered definitions and reports negative savings for small lists', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-analysis-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = join(dir, 'config.json');
  const tools = join(dir, 'tools.json');
  const visible = { name: 'read', inputSchema: {} };
  await writeFile(config, JSON.stringify({
    name: 'Example', command: 'must-not-run', exclude: ['write'],
  }));
  await writeFile(tools, JSON.stringify([visible, { name: 'write', inputSchema: {} }]));
  const result = spawnSync(process.execPath, [
    '--import', 'tsx', 'src/index.ts', 'analyze', '--config', config,
    '--tools', tools, '--encoding', 'cl100k_base', '--json',
  ], { encoding: 'utf-8' });
  assert.equal(result.status, 0, result.stderr);
  const markdown = generateSkillMd('Example', [visible], PACKAGE_VERSION);
  const toolTokens = encode(JSON.stringify([visible])).length;
  const frontmatterTokens = encode(markdown.split('\n').slice(0, 5).join('\n')).length;
  assert.deepEqual(JSON.parse(result.stdout), {
    encoding: 'cl100k_base',
    servers: [{
      server: 'Example',
      toolCount: 1,
      toolTokens,
      frontmatterTokens,
      skillTokens: encode(markdown).length,
      initialReductionPercent: Number(((toolTokens - frontmatterTokens) * 100 / toolTokens).toFixed(2)),
    }],
  });

  await writeFile(tools, JSON.stringify({
    schemaVersion: 1, serverName: 'Other', generatedAt: new Date(0).toISOString(), tools: [visible],
  }));
  await assert.rejects(analyze({ config, tools }), /"Other", not "Example"/);
});
