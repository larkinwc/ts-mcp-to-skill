import { Command } from 'commander';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { MCPExecutor } from './executor';
import { analyze } from './analyze';
import { doctor } from './doctor';
import { MCPSkillGenerator } from './generator';
import { skillNameFromServerName } from './generator/skill-md';
import { withFilters } from './mcp/filter';
import { loadServerSnapshot } from './mcp/snapshot';
import { readTemplate, refreshSkill } from './refresh';
import { installSkill, validateSkill } from './skills';
import { wizard } from './wizard';
import { introspectMCPServer } from './mcp/client';
import {
  loadConfigDocument,
  parseToolCall,
  selectServerConfigs,
} from './mcp/config';
import type { ToolSnapshot } from './mcp/types';
import { PACKAGE_VERSION } from './version';

interface SelectionOptions {
  server?: string;
  all?: boolean;
}

interface GenerateCommandOptions extends SelectionOptions {
  mcpConfig: string;
  outputDir: string;
  include?: string;
  exclude?: string;
  template?: string;
  exclusive?: boolean;
  tools?: string;
  allowEmpty?: boolean;
  json?: boolean;
}

function safeSkillOutputDirectory(root: string, serverName: string): string {
  const slug = skillNameFromServerName(serverName);
  const outputDir = path.resolve(root, slug);
  const relative = path.relative(root, outputDir);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`MCP server name "${serverName}" escapes the output directory`);
  }
  return outputDir;
}

async function generateSkills(options: GenerateCommandOptions): Promise<void> {
  const document = await loadConfigDocument(path.resolve(options.mcpConfig));
  const configs = selectServerConfigs(document, options).map((config) => withFilters(config, options));
  if (options.tools && configs.length !== 1) {
    throw new Error('--tools can only be used when generating one server');
  }

  const snapshot = options.tools
    ? await loadServerSnapshot(options.tools, configs[0].name)
    : undefined;

  const outputRoot = path.resolve(options.outputDir);
  const outputDirs = configs.map((config) =>
    configs.length > 1
      ? safeSkillOutputDirectory(outputRoot, config.name)
      : outputRoot
  );
  if (new Set(outputDirs).size !== outputDirs.length) {
    throw new Error('Multiple MCP server names resolve to the same output directory');
  }

  const results = [];
  for (const [index, config] of configs.entries()) {
    const outputDir = outputDirs[index];
    const generator = new MCPSkillGenerator(config, outputDir, {
      allowEmpty: options.allowEmpty,
      tools: snapshot?.tools,
      template: await readTemplate(outputDir, options.template),
      exclusive: options.exclusive,
      quiet: options.json,
    });
    results.push(await generator.generate());
  }

  if (options.json) {
    console.log(JSON.stringify(configs.length === 1 ? results[0] : results, null, 2));
  }
}

async function inspectServers(
  options: SelectionOptions & { config: string; output?: string }
): Promise<void> {
  const document = await loadConfigDocument(path.resolve(options.config));
  const configs = selectServerConfigs(document, options);
  const snapshots: ToolSnapshot[] = [];

  for (const config of configs) {
    const tools = await introspectMCPServer(config);
    snapshots.push({
      schemaVersion: 1,
      serverName: config.name,
      generatedAt: new Date().toISOString(),
      tools,
    });
  }

  const payload = configs.length === 1 ? snapshots[0] : snapshots;
  const json = `${JSON.stringify(payload, null, 2)}\n`;
  if (options.output) {
    await fs.writeFile(path.resolve(options.output), json, 'utf-8');
  } else {
    process.stdout.write(json);
  }
}

async function readStandardInput(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf-8');
}

export async function run(argv: string[] = process.argv): Promise<void> {
  const program = new Command();
  program
    .name('mcp-to-skill')
    .description('Convert MCP servers to Agent Skills with progressive disclosure')
    .version(PACKAGE_VERSION);

  program
    .command('generate')
    .description('Generate an Agent Skill from an MCP server configuration')
    .option('--include <patterns>', 'Allow comma-separated tool names or * patterns')
    .option('--exclude <patterns>', 'Block matching tools, overriding --include')
    .option('--template <file>', 'Markdown body template containing {{tools}}')
    .requiredOption('--mcp-config <path>', 'Path to MCP server configuration JSON')
    .requiredOption('--output-dir <path>', 'Output directory for generated skill')
    .option('--server <name>', 'Server to select from a multi-server config')
    .option('--all', 'Generate every server in a multi-server config')
    .option('--tools <path>', 'Use an offline tool snapshot instead of introspection')
    .option('--allow-empty', 'Allow generation with zero tools')
    .option('--json', 'Emit a machine-readable result')
    .action(generateSkills);

  program
    .command('wizard')
    .description('Interactively select an MCP server, output directory and filters')
    .action(async () => generateSkills({ ...await wizard(), exclusive: true }));

  program
    .command('doctor')
    .description('Check configuration and live discovery without calling tools')
    .requiredOption('--config <path>', 'Path to MCP server configuration JSON')
    .option('--server <name>', 'Server to check')
    .option('--all', 'Check every configured server')
    .option('--json', 'Emit a machine-readable report')
    .action(doctor);

  program
    .command('analyze')
    .description('Compare tool schema, skill metadata and full skill token counts')
    .requiredOption('--config <path>', 'Path to MCP server configuration JSON')
    .option('--server <name>', 'Server to analyze')
    .option('--all', 'Analyze every configured server')
    .option('--tools <path>', 'Use an offline snapshot for one server')
    .option('--encoding <encoding>', 'o200k_base (default) or cl100k_base')
    .option('--json', 'Emit machine-readable token counts')
    .action(analyze);

  program
    .command('validate <skill-dir>')
    .description('Check generated skill files offline')
    .option('--json', 'Emit a machine-readable result')
    .action(async (dir: string, options: { json?: boolean }) => {
      const result = await validateSkill(dir);
      if (options.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(`Valid skill: ${result.name} (${result.toolCount} tools)`);
        for (const warning of result.warnings) console.warn(`Warning: ${warning}`);
      }
    });

  program
    .command('install <skill-dir>')
    .description('Validate and install a skill into the current project or your home directory')
    .requiredOption('--agent <agent>', 'claude, codex or cursor')
    .option('--global', 'Install for the current user instead of this project')
    .option('--force', 'Replace existing managed files')
    .action(async (dir: string, options: { agent: string; global?: boolean; force?: boolean }) => {
      console.log(`Installed skill at ${await installSkill(dir, options)}`);
    });

  program
    .command('inspect')
    .description('Introspect MCP tools and emit a reusable JSON snapshot')
    .requiredOption('--config <path>', 'Path to MCP server configuration JSON')
    .option('--server <name>', 'Server to select from a multi-server config')
    .option('--all', 'Inspect every server in a multi-server config')
    .option('--output <path>', 'Write the snapshot to a file')
    .action(inspectServers);

  program
    .command('refresh')
    .description('Refresh a generated skill while preserving custom instructions')
    .argument('<skill-dir>', 'Generated skill directory')
    .option('--config <path>', 'Override the stored MCP configuration')
    .option('--tools <path>', 'Use an offline tool snapshot instead of introspection')
    .option('--allow-empty', 'Allow refresh with zero tools')
    .option('--json', 'Emit a machine-readable result')
    .option('--dry-run', 'Preview tool changes without writing any files')
    .option('--template <file>', 'Replace the stored Markdown body template')
    .option('--watch [seconds]', 'Poll for tool changes every 30 seconds by default')
    .action(refreshSkill);

  program
    .command('exec')
    .description('Execute MCP tools at runtime')
    .requiredOption('--config <path>', 'Path to mcp-config.json')
    .option('--server <name>', 'Server to select from a multi-server config')
    .option('--list', 'List available tools')
    .option('--describe <tool>', 'Get detailed schema for a tool')
    .option('--call <json>', 'Call a tool with JSON arguments')
    .option('--call-file <path>', 'Read a tool call from a JSON file')
    .option('--call-stdin', 'Read a tool call from standard input')
    .action(async (options: {
      config: string;
      server?: string;
      list?: boolean;
      describe?: string;
      call?: string;
      callFile?: string;
      callStdin?: boolean;
    }) => {
      const document = await loadConfigDocument(path.resolve(options.config));
      const [config] = selectServerConfigs(document, { server: options.server });
      const requestedActions = [
        options.list,
        options.describe !== undefined,
        options.call !== undefined,
        options.callFile !== undefined,
        options.callStdin,
      ].filter(Boolean).length;
      if (requestedActions !== 1) {
        throw new Error(
          'Choose exactly one of --list, --describe, --call, --call-file, or --call-stdin'
        );
      }
      const callJson = options.call
        ?? (options.callFile
          ? await fs.readFile(path.resolve(options.callFile), 'utf-8')
          : options.callStdin
            ? await readStandardInput()
            : undefined);

      const executor = new MCPExecutor(config);
      try {
        if (options.list) {
          console.log(JSON.stringify(await executor.listTools(), null, 2));
        } else if (options.describe) {
          const schema = await executor.describeTool(options.describe);
          if (!schema) throw new Error(`Tool not found: ${options.describe}`);
          console.log(JSON.stringify(schema, null, 2));
        } else if (callJson !== undefined) {
          const call = parseToolCall(callJson);
          const result = await executor.callTool(call.tool, call.arguments ?? {});
          console.log(JSON.stringify(result, null, 2));
        }
      } finally {
        await executor.close();
      }
    });

  try {
    await program.parseAsync(argv);
  } catch (error) {
    console.error(
      'Error:',
      error instanceof Error ? error.message : String(error)
    );
    process.exitCode = 1;
  }
}
