import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { z } from 'zod';
import {
  CUSTOM_CONTENT_END,
  CUSTOM_CONTENT_START,
  skillNameFromServerName,
  validateTemplate,
} from './generator/skill-md';
import {
  findLiteralSecretWarnings,
  mcpServerConfigSchema,
  toolSnapshotSchema,
} from './mcp/config';
import { filterTools } from './mcp/filter';

const files = ['mcp-config.json', 'tools.json', 'template.md', 'SKILL.md'] as const;
type Asset = (typeof files)[number];

async function stat(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function checkFile(file: string) {
  const info = await stat(file);
  if (info && !info.isFile()) {
    throw new Error(`Expected a regular file, not a symlink or directory: ${file}`);
  }
  return info;
}

function parseJson(file: string, value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    // JSON.parse diagnostics can contain literal secrets from mcp-config.json.
    throw new Error(`Invalid JSON in ${file}`);
  }
}

function markerPosition(markdown: string, marker: string) {
  const index = markdown.indexOf(marker);
  const after = index + marker.length;
  if (
    index < 0 || index !== markdown.lastIndexOf(marker) ||
    markdown[index - 1] !== '\n' ||
    !(after === markdown.length || markdown[after] === '\n' || markdown.startsWith('\r\n', after))
  ) {
    throw new Error(`SKILL.md requires exactly one standalone marker: ${marker}`);
  }
  return index;
}

function validateMarkdown(markdown: string, name: string) {
  // The generator uses single-line JSON strings, a strict subset of YAML.
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(markdown);
  if (!match) throw new Error('Missing or malformed SKILL.md frontmatter');
  const fields = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^(name|description|version):[ \t]+(.+)$/.exec(line);
    if (!field || fields.has(field[1])) {
      throw new Error('Invalid or duplicate SKILL.md frontmatter field');
    }
    const value = parseJson(`SKILL.md frontmatter ${field[1]}`, field[2]);
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`Invalid SKILL.md frontmatter ${field[1]}`);
    }
    fields.set(field[1], value);
  }
  if (fields.get('name') !== name) {
    throw new Error(`SKILL.md frontmatter name must match "${name}"`);
  }
  if (!fields.has('description') || !fields.has('version')) {
    throw new Error('SKILL.md frontmatter requires description and version');
  }

  const start = markerPosition(markdown, CUSTOM_CONTENT_START);
  const end = markerPosition(markdown, CUSTOM_CONTENT_END);
  if (end < start) throw new Error('SKILL.md custom content markers are out of order');
  if (!markdown.slice(match[0].length, start).trim()) throw new Error('Missing SKILL.md body');
}

async function readSkill(dir: string) {
  const root = path.resolve(dir);
  if (!(await fs.lstat(root)).isDirectory()) {
    throw new Error(`Expected a skill directory, not a symlink or file: ${root}`);
  }
  // Install these exact bytes, never a second read of the source paths.
  const assets = new Map<Asset, Buffer>();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  async function read(asset: Asset) {
    const file = path.join(root, asset);
    if (!(await checkFile(file))) {
      if (asset === 'template.md') return '';
      throw new Error(`Missing required skill file: ${file}`);
    }
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const bytes = await handle.readFile();
      assets.set(asset, bytes);
      try {
        return decoder.decode(bytes);
      } catch {
        throw new Error(`Invalid UTF-8 in ${file}`);
      }
    } finally {
      await handle.close();
    }
  }

  const config = mcpServerConfigSchema.safeParse(
    parseJson('mcp-config.json', await read('mcp-config.json'))
  );
  if (!config.success) {
    throw new Error(`Invalid mcp-config.json: ${config.error.issues[0].message}`);
  }
  const snapshot = toolSnapshotSchema.safeParse(
    parseJson('tools.json', await read('tools.json'))
  );
  if (!snapshot.success) {
    const issue = snapshot.error.issues[0];
    throw new Error(`Invalid tools.json ${issue.path.join('.')}: ${issue.message}`);
  }
  const { serverName, generatedAt, tools } = snapshot.data;
  if (serverName !== config.data.name) {
    throw new Error('tools.json serverName does not match mcp-config.json name');
  }
  if (!z.iso.datetime({ offset: true }).safeParse(generatedAt).success) {
    throw new Error('Invalid tools.json generatedAt timestamp');
  }
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`Duplicate tool name in tools.json: ${tool.name}`);
    names.add(tool.name);
    const { type, properties, required } = tool.inputSchema;
    if (
      (type !== undefined && type !== 'object') ||
      (properties !== undefined && (!properties || typeof properties !== 'object' || Array.isArray(properties))) ||
      (required !== undefined && (!Array.isArray(required) || required.some((key) => typeof key !== 'string')))
    ) {
      throw new Error(`Invalid tools.json inputSchema for ${tool.name}`);
    }
  }
  if (filterTools(config.data, tools).length !== tools.length) {
    throw new Error('tools.json contains tools not allowed by mcp-config.json filters');
  }
  const name = skillNameFromServerName(serverName);
  validateMarkdown(await read('SKILL.md'), name);
  const template = await read('template.md');
  if (assets.has('template.md')) validateTemplate(template);

  const warnings: string[] = [];
  if (!tools.length) warnings.push('tools.json contains no tools');
  const secrets = findLiteralSecretWarnings(config.data);
  if (secrets.length) {
    warnings.push(`Literal secret-like values in mcp-config.json: ${secrets.join(', ')}. Use environment references instead.`);
  }
  return { assets, result: { name, toolCount: tools.length, warnings } };
}

export async function validateSkill(dir: string) {
  return (await readSkill(dir)).result;
}

const agentDirectories: Record<string, string> = {
  claude: '.claude',
  'claude-code': '.claude',
  codex: '.agents',
  cursor: '.cursor',
};

export async function installSkill(
  dir: string,
  options: { agent: string; global?: boolean; force?: boolean }
): Promise<string> {
  if (!Object.hasOwn(agentDirectories, options.agent)) {
    throw new Error('Unsupported agent. Choose claude, codex, or cursor.');
  }
  const agent = agentDirectories[options.agent];
  const { assets, result } = await readSkill(dir);
  const root = options.global ? homedir() : process.cwd();
  if (!path.isAbsolute(root) || !(await fs.lstat(root)).isDirectory()) {
    throw new Error(`Unsafe installation root: ${root}`);
  }
  const parent = path.join(root, agent);
  const skills = path.join(parent, 'skills');
  const destination = path.join(skills, result.name);
  // Never recursively create a path through a symlink in the project.
  for (const directory of [parent, skills, destination]) {
    const existing = await stat(directory);
    if (!existing) {
      await fs.mkdir(directory, { mode: 0o700 });
    } else if (!existing.isDirectory()) {
      throw new Error(`Expected a directory, not a symlink or file: ${directory}`);
    } else if (directory === destination && !options.force) {
      throw new Error(`Skill already exists at ${destination}. Use --force to replace generated files.`);
    }
  }

  for (const asset of files) {
    const target = path.join(destination, asset);
    if (await checkFile(target) && !assets.has(asset)) {
      throw new Error(`Source has no ${asset}; move ${target} before installing to avoid a stale template.`);
    }
  }
  // Replace individual entries rather than truncating hard links or deleting
  // an existing directory (which may contain unrelated user files).
  const staging = await fs.mkdtemp(path.join(destination, '.install-'));
  try {
    for (const [asset, bytes] of assets) {
      await fs.writeFile(path.join(staging, asset), bytes, { flag: 'wx', mode: 0o600 });
    }
    for (const asset of files) {
      if (!assets.has(asset)) continue;
      const from = path.join(staging, asset);
      const to = path.join(destination, asset);
      if (options.force) await fs.rename(from, to);
      else await fs.link(from, to);
    }
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
  return destination;
}
