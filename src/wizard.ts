import type { Stats } from 'node:fs';
import { lstat, opendir } from 'node:fs/promises';
import * as path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { loadConfigDocument } from './mcp/config';
import { isHttpConfig } from './mcp/types';

interface WizardOptions {
  mcpConfig: string;
  outputDir: string;
  server?: string;
  include?: string;
  exclude?: string;
}

async function checkDestination(outputDir: string): Promise<void> {
  let stats: Stats;
  try {
    stats = await lstat(outputDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!stats.isDirectory()) {
    throw new Error('Choose a new or empty output directory, not a file or symbolic link.');
  }
  const dir = await opendir(outputDir);
  try {
    if (await dir.read()) {
      throw new Error('Output directory is not empty. Choose a new directory or use refresh for an existing skill.');
    }
  } finally {
    await dir.close();
  }
}

export async function wizard(): Promise<WizardOptions> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Wizard requires an interactive terminal. Use generate for non-interactive runs.');
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answers = rl[Symbol.asyncIterator]();
  rl.on('SIGINT', () => rl.close());
  async function ask(prompt: string): Promise<string> {
    rl.setPrompt(prompt);
    rl.prompt();
    const answer = await answers.next();
    if (answer.done) throw new Error('Generation cancelled.');
    return answer.value.trim();
  }

  try {
    const config = await ask('Path to an existing MCP config (JSON): ');
    if (!config) throw new Error('An MCP configuration path is required.');
    const mcpConfig = path.resolve(config);
    const document = await loadConfigDocument(mcpConfig).catch(() => {
      throw new Error('Choose a readable JSON file with a valid MCP server or mcpServers map.');
    });
    const names = Object.keys(document.servers);
    let server = names[0];
    if (names.length > 1) {
      for (const [index, name] of names.entries()) {
        console.log(`${index + 1}. ${JSON.stringify(name)}`);
      }
      const choice = await ask(`Server number (1-${names.length}): `);
      if (!/^[1-9]\d*$/.test(choice) || Number(choice) > names.length) {
        throw new Error('Select a server by its number.');
      }
      server = names[Number(choice) - 1];
    }

    const destination = await ask('Output directory (new or empty): ');
    if (!destination) throw new Error('An output directory is required.');
    const outputDir = path.resolve(destination);
    await checkDestination(outputDir);
    const include = await ask('Include tools (comma-separated patterns, * wildcard; optional): ');
    const exclude = await ask('Exclude tools (comma-separated patterns, * wildcard; optional): ');
    const action = isHttpConfig(document.servers[server]) ? 'Connect to' : 'Start';
    const confirm = await ask(
      `${action} ${JSON.stringify(server)} and generate in ${JSON.stringify(outputDir)}? [y/N] `
    );
    if (!/^y(es)?$/i.test(confirm)) throw new Error('Generation cancelled.');
    return {
      mcpConfig,
      outputDir,
      server,
      include: include || undefined,
      exclude: exclude || undefined,
    };
  } finally {
    rl.close();
  }
}
