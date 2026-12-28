import { generateSkillMd } from './generator/skill-md';
import { introspectMCPServer } from './mcp/client';
import { loadConfigDocument, selectServerConfigs } from './mcp/config';
import { filterTools } from './mcp/filter';
import { loadServerSnapshot } from './mcp/snapshot';
import { PACKAGE_VERSION } from './version';

export async function analyze(options: {
  config: string;
  server?: string;
  all?: boolean;
  tools?: string;
  json?: boolean;
  encoding?: string;
}): Promise<void> {
  const encoding = options.encoding ?? 'o200k_base';
  if (encoding !== 'o200k_base' && encoding !== 'cl100k_base') {
    throw new Error('Use --encoding o200k_base or cl100k_base');
  }
  const configs = selectServerConfigs(await loadConfigDocument(options.config), options);
  if (options.tools && configs.length !== 1) {
    throw new Error('--tools can only be used when analyzing one server');
  }
  const snapshot = options.tools
    ? await loadServerSnapshot(options.tools, configs[0].name)
    : undefined;
  // Load only the vocabulary selected at runtime, and only for analyze.
  const { countTokens } = encoding === 'o200k_base'
    ? await import('gpt-tokenizer/encoding/o200k_base')
    : await import('gpt-tokenizer/encoding/cl100k_base');
  // Count special-token strings in tool descriptions as ordinary text.
  const tokenOptions = { disallowedSpecial: new Set<string>() };
  const servers = [];
  for (const config of configs) {
    const tools = snapshot
      ? filterTools(config, snapshot.tools)
      : await introspectMCPServer(config);
    const markdown = generateSkillMd(config.name, tools, PACKAGE_VERSION);
    const frontmatter = markdown.slice(0, markdown.indexOf('\n\n'));
    const toolTokens = countTokens(JSON.stringify(tools), tokenOptions);
    const frontmatterTokens = countTokens(frontmatter, tokenOptions);
    const skillTokens = countTokens(markdown, tokenOptions);
    servers.push({
      server: config.name,
      toolCount: tools.length,
      toolTokens,
      frontmatterTokens,
      skillTokens,
      initialReductionPercent: Number(((toolTokens - frontmatterTokens) * 100 / toolTokens).toFixed(2)),
    });
  }

  if (options.json) {
    console.log(JSON.stringify({ encoding, servers }, null, 2));
    return;
  }
  console.log(`Token counts (${encoding})`);
  for (const result of servers) {
    console.log(`${result.server} (${result.toolCount} tools)`);
    console.log(`  Full MCP tool list: ${result.toolTokens} tokens`);
    console.log(`  Skill frontmatter: ${result.frontmatterTokens} tokens`);
    console.log(`  Full SKILL.md: ${result.skillTokens} tokens`);
    console.log(`  Initial reduction: ${result.initialReductionPercent}%`);
  }
}
