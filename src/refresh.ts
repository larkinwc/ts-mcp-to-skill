import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { compareTools, MCPSkillGenerator } from './generator';
import { extractCustomContent } from './generator/skill-md';
import { loadConfigDocument, selectServerConfigs } from './mcp/config';
import { loadServerSnapshot } from './mcp/snapshot';

interface RefreshOptions {
  config?: string;
  tools?: string;
  template?: string;
  allowEmpty?: boolean;
  json?: boolean;
  dryRun?: boolean;
  watch?: string | true;
}

export async function readTemplate(dir: string, file?: string): Promise<string | undefined> {
  if (file) return fs.readFile(file, 'utf-8');
  try {
    return await fs.readFile(path.join(dir, 'template.md'), 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

async function refreshOnce(dir: string, options: RefreshOptions, initial: boolean): Promise<void> {
  const stored = await loadConfigDocument(path.join(dir, 'mcp-config.json'));
  const [config] = selectServerConfigs(stored, {});
  let connection = config;
  if (options.config) {
    const [override] = selectServerConfigs(await loadConfigDocument(options.config), {});
    if (override.name !== config.name) throw new Error('Override must use the same server name');
    // Changing connection details must not widen a generated skill's tool policy.
    if (config.include && override.include && JSON.stringify(config.include) !== JSON.stringify(override.include)) {
      throw new Error('Override conflicts with the stored include filter');
    }
    connection = {
      ...override,
      include: config.include ?? override.include,
      exclude: config.exclude && override.exclude
        ? [...new Set([...config.exclude, ...override.exclude])]
        : config.exclude ?? override.exclude,
    };
  }

  const previousMarkdown = await fs.readFile(path.join(dir, 'SKILL.md'), 'utf-8');
  const customContent = extractCustomContent(previousMarkdown);
  const snapshotPath = path.join(dir, 'tools.json');
  const previous = await loadServerSnapshot(snapshotPath, config.name).catch((error) => {
    if (error.cause?.code !== 'ENOENT') throw error;
    return undefined;
  });
  const snapshot = options.tools ? await loadServerSnapshot(options.tools, config.name) : undefined;
  const generator = new MCPSkillGenerator(connection, dir, {
    allowEmpty: options.allowEmpty,
    tools: snapshot?.tools,
    customContent,
    template: await readTemplate(dir, options.template),
    quiet: options.json || options.dryRun || !initial,
  });
  const result = await generator.prepare();
  const changes = compareTools(previous?.tools ?? [], result.snapshot.tools);
  const { added, removed, changed } = changes;
  if (!initial && !added.length && !removed.length && !changed.length) return;

  let legacyBackup: string | undefined;
  if (!options.dryRun) {
    if (customContent === undefined) {
      legacyBackup = path.join(dir, 'SKILL.md.previous');
      await fs.writeFile(legacyBackup, previousMarkdown, { flag: 'wx' });
    }
    await generator.write(result);
  }
  if (options.json) {
    console.log(JSON.stringify({ ...result, changes, legacyBackup, dryRun: !!options.dryRun }, null, options.watch ? 0 : 2));
    return;
  }
  if (legacyBackup) console.warn(`Previous skill preserved at ${legacyBackup}`);
  if (options.dryRun) {
    console.log('Preview only; no files written.');
    for (const warning of result.warnings) console.warn(`Warning: ${warning}`);
  }
  console.log(`Tool changes: +${added.length} -${removed.length} ~${changed.length}`);
  for (const [sign, names] of [['+', added], ['-', removed], ['~', changed]] as const) {
    for (const name of names) console.log(`${sign} ${name}`);
  }
}

export async function refreshSkill(skillDir: string, options: RefreshOptions): Promise<void> {
  const dir = path.resolve(skillDir);
  const seconds = options.watch === true ? 30 : Number(options.watch);
  if (options.watch !== undefined) {
    if (options.dryRun || options.allowEmpty) throw new Error('--watch cannot be combined with --dry-run or --allow-empty');
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) {
      throw new Error('--watch expects an integer between 1 and 86400 seconds');
    }
  }
  await refreshOnce(dir, options, true);
  if (!options.watch) return;
  if (!options.json) console.log(`Watching every ${seconds}s. Press Ctrl+C to stop.`);
  while (true) {
    await delay(seconds * 1000);
    await refreshOnce(dir, options, false);
  }
}
