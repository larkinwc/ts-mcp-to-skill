import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  CUSTOM_CONTENT_END,
  CUSTOM_CONTENT_START,
  generateSkillMd,
} from '../src/generator/skill-md';
import { installSkill, validateSkill } from '../src/skills';

const serverName = '../Echo Server';
const config = { name: serverName, command: 'offline', env: { API_KEY: '${UNSET_KEY}' } };
const tool = { name: 'echo', inputSchema: { type: 'object' } };
const snapshot = {
  schemaVersion: 1,
  generatedAt: '2026-01-01T00:00:00.000Z',
  serverName,
  tools: [tool],
};

async function fixture(t: TestContext, template?: string) {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'skill-test-')));
  const source = join(root, 'source');
  const project = join(root, 'project');
  const home = join(root, 'home');
  const cwd = process.cwd();
  const homeKey = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const previousHome = process.env[homeKey];
  t.after(async () => {
    process.chdir(cwd);
    if (previousHome === undefined) delete process.env[homeKey];
    else process.env[homeKey] = previousHome;
    await fs.rm(root, { recursive: true, force: true });
  });
  for (const dir of [source, project, home]) await fs.mkdir(dir);
  process.chdir(project);
  process.env[homeKey] = home;
  assert.equal(homedir(), home);
  assert.equal(process.cwd(), project);

  const markdown = generateSkillMd(serverName, snapshot.tools, '0.4.0', '', template);
  await fs.writeFile(join(source, 'SKILL.md'), markdown);
  await fs.writeFile(join(source, 'mcp-config.json'), JSON.stringify(config));
  await fs.writeFile(join(source, 'tools.json'), JSON.stringify(snapshot));
  if (template) await fs.writeFile(join(source, 'template.md'), template);
  return { root, source, home, project, markdown };
}

test('installs only generated assets for all agents at project and personal scope', async (t) => {
  const { source, home, project } = await fixture(t, '# {{server}}\n{{tools}}');
  await fs.writeFile(join(source, '.env'), 'not part of the skill');
  await fs.mkdir(join(source, 'unrelated'));
  const expected = ['SKILL.md', 'mcp-config.json', 'template.md', 'tools.json'];
  for (const [agent, directory] of Object.entries({
    claude: '.claude', codex: '.agents', cursor: '.cursor',
  })) {
    for (const global of [false, true]) {
      const destination = await installSkill(source, global ? { agent, global } : { agent });
      assert.equal(destination, join(global ? home : project, directory, 'skills', 'echo-server'));
      assert.deepEqual((await fs.readdir(destination)).sort(), expected);
      for (const asset of expected) {
        assert.deepEqual(await fs.readFile(join(destination, asset)), await fs.readFile(join(source, asset)));
      }
    }
  }
  await assert.rejects(installSkill(source, { agent: '../other' }), /Unsupported agent/);
});

test('force replaces generated files without deleting extras or truncating hard links', async (t) => {
  const { source, markdown } = await fixture(t);
  const options = { agent: 'claude-code' };
  const destination = await installSkill(source, options);
  const installed = join(destination, 'SKILL.md');
  const notes = join(destination, 'notes.md');
  await fs.writeFile(installed, 'local edits');
  await fs.link(installed, notes);
  await assert.rejects(installSkill(source, options), /--force/);
  assert.equal(await fs.readFile(installed, 'utf8'), 'local edits');
  await installSkill(source, { ...options, force: true });
  assert.equal(await fs.readFile(installed, 'utf8'), markdown);
  assert.equal(await fs.readFile(notes, 'utf8'), 'local edits');
  const template = join(destination, 'template.md');
  await fs.writeFile(template, 'existing template');
  await assert.rejects(installSkill(source, { ...options, force: true }), /template.md/);
  assert.equal(await fs.readFile(template, 'utf8'), 'existing template');
});

test('rejects symlinks at every installation level and preflights all managed files', async (t) => {
  const { root, source, project } = await fixture(t);
  const options = { agent: 'cursor', force: true };
  const outside = join(root, 'outside');
  await fs.mkdir(outside);
  let target = project;
  for (const component of ['.cursor', 'skills', 'echo-server']) {
    target = join(target, component);
    await fs.symlink(outside, target, 'dir');
    await assert.rejects(installSkill(source, options), /symlink/);
    assert.deepEqual(await fs.readdir(outside), []);
    await fs.unlink(target);
    await fs.mkdir(target);
  }
  const sentinel = join(outside, 'sentinel');
  await fs.writeFile(sentinel, 'untouched');
  await fs.symlink(sentinel, join(target, 'SKILL.md'));
  await assert.rejects(installSkill(source, options), /symlink/);
  assert.deepEqual(await fs.readdir(target), ['SKILL.md']);
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'untouched');

  const linked = join(root, 'linked');
  await fs.symlink(source, linked, 'dir');
  await assert.rejects(validateSkill(linked), /symlink/);
  await fs.symlink(sentinel, join(source, 'template.md'));
  await assert.rejects(installSkill(source, { agent: 'codex' }), /symlink/);
  assert.deepEqual(await fs.readdir(project), ['.cursor']);
});

test('validates generated metadata offline and warns without disclosing secrets', async (t) => {
  const { source } = await fixture(t);
  assert.deepEqual(await validateSkill(source), { name: 'echo-server', toolCount: 1, warnings: [] });
  const file = join(source, 'mcp-config.json');
  await fs.writeFile(file, JSON.stringify({ ...config, env: { API_KEY: 'sensitive' } }));
  const { warnings } = await validateSkill(source);
  assert.match(warnings.join(), /API_KEY/);
  assert.doesNotMatch(warnings.join(), /sensitive/);
  await fs.writeFile(file, '{"secret":"sensitive"');
  await assert.rejects(validateSkill(source), { message: 'Invalid JSON in mcp-config.json' });
  await fs.writeFile(file, JSON.stringify({ name: serverName }));
  await assert.rejects(validateSkill(source), /mcp-config.json/);
  await fs.unlink(file);
  await assert.rejects(validateSkill(source), /Missing.*mcp-config.json/);
});

test('refuses malformed, mismatched, duplicate, or filtered snapshots before installing', async (t) => {
  const { source, project } = await fixture(t);
  await fs.writeFile(join(source, 'mcp-config.json'), JSON.stringify({ ...config, exclude: ['hidden*'] }));
  for (const invalid of [
    [tool],
    { ...snapshot, generatedAt: 'invalid' },
    { ...snapshot, serverName: 'other' },
    { ...snapshot, tools: [{ name: 'echo' }] },
    { ...snapshot, tools: [{ ...tool, inputSchema: { required: true } }] },
    { ...snapshot, tools: [tool, tool] },
    { ...snapshot, tools: [{ ...tool, name: 'hidden_tool' }] },
  ]) {
    await fs.writeFile(join(source, 'tools.json'), JSON.stringify(invalid));
    await assert.rejects(installSkill(source, { agent: 'claude' }), /tools.json/);
  }
  assert.deepEqual(await fs.readdir(project), []);
});

test('rejects broken frontmatter, ambiguous custom markers, and invalid templates', async (t) => {
  const { source, markdown } = await fixture(t);
  const file = join(source, 'SKILL.md');
  for (const invalid of [
    markdown.slice(4),
    markdown.replace('echo-server', '../escape'),
    markdown.replace(/^description: .*$/m, 'description: ""'),
    markdown.replace(/^version: .*$/m, 'name: "echo-server"'),
    markdown.replace(CUSTOM_CONTENT_END, ''),
    markdown.replace(CUSTOM_CONTENT_END, `inline ${CUSTOM_CONTENT_END}`),
    markdown.replace(CUSTOM_CONTENT_START, '') + CUSTOM_CONTENT_START,
    markdown + CUSTOM_CONTENT_END,
  ]) {
    await fs.writeFile(file, invalid);
    await assert.rejects(validateSkill(source), /SKILL.md/);
  }
  await fs.writeFile(file, markdown.replaceAll('\n', '\r\n'));
  assert.equal((await validateSkill(source)).name, 'echo-server');
  for (const template of ['no tools', '---\nname: injected\n---\n{{tools}}', `{{tools}}${CUSTOM_CONTENT_END}`]) {
    await fs.writeFile(join(source, 'template.md'), template);
    await assert.rejects(validateSkill(source), /template/i);
  }
});
