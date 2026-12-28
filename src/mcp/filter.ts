import type { MCPServerConfig, MCPTool } from './types';

// Only '*' is special. On a mismatch, let the last star consume one more
// character rather than backtracking through combinations of earlier stars.
function matches(name: string, pattern: string): boolean {
  let i = 0;
  let j = 0;
  let star = -1;
  let retry = 0;
  while (i < name.length) {
    if (pattern[j] === '*') {
      star = j++;
      retry = i;
    } else if (pattern[j] === name[i]) {
      i++;
      j++;
    } else if (star !== -1) {
      j = star + 1;
      i = ++retry;
    } else {
      return false;
    }
  }
  while (pattern[j] === '*') j++;
  return j === pattern.length;
}

function isAllowed(config: MCPServerConfig, name: string): boolean {
  return (!config.include || config.include.some((pattern) => matches(name, pattern)))
    && !config.exclude?.some((pattern) => matches(name, pattern));
}

export function assertToolAllowed(config: MCPServerConfig, name: string): void {
  if (!isAllowed(config, name)) {
    throw new Error(`Tool "${name}" is not allowed by the filters for "${config.name}"`);
  }
}

export function filterTools(config: MCPServerConfig, tools: MCPTool[]): MCPTool[] {
  if (!config.include && !config.exclude?.length) return tools;
  return tools.filter((tool) => isAllowed(config, tool.name));
}

function parsePatterns(flag: string, value: string): string[] {
  const patterns = value.split(',').map((pattern) => pattern.trim());
  if (patterns.includes('')) {
    throw new Error(`--${flag} requires non-empty, comma-separated tool patterns`);
  }
  return patterns;
}

export function withFilters(
  config: MCPServerConfig,
  options: { include?: string; exclude?: string }
): MCPServerConfig {
  if (options.include === undefined && options.exclude === undefined) return config;
  const result = { ...config };
  if (options.include !== undefined) {
    const include = parsePatterns('include', options.include);
    // Combining two allowlists by union would grant additional access.
    if (config.include && !include.every((pattern) => config.include?.includes(pattern))) {
      throw new Error(`--include cannot override configured include patterns for "${config.name}"`);
    }
    result.include = include;
  }
  if (options.exclude !== undefined) {
    const exclude = parsePatterns('exclude', options.exclude);
    result.exclude = config.exclude ? [...new Set([...config.exclude, ...exclude])] : exclude;
  }
  return result;
}
