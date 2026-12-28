import { introspectMCPServer } from './mcp/client';
import {
  loadConfigDocument,
  resolveConfigEnvironment,
  selectServerConfigs,
} from './mcp/config';
import { MCPConnectionError } from './mcp/transport';
import { isHttpConfig, type MCPConfigDocument, type MCPServerConfig, type MCPTool } from './mcp/types';

interface DoctorOptions {
  config: string;
  server?: string;
  all?: boolean;
  json?: boolean;
}

interface Check {
  server?: string;
  check: string;
  ok: boolean;
  message: string;
  toolCount?: number;
}

function report(checks: Check[], json?: boolean): void {
  const ok = checks.every((check) => check.ok);
  if (!ok) process.exitCode = 1;
  if (json) {
    console.log(JSON.stringify({ ok, checks }, null, 2));
    return;
  }
  for (const check of checks) {
    const server = check.server ? `${JSON.stringify(check.server)} ` : '';
    console.log(`${check.ok ? 'OK' : 'FAIL'} ${server}${check.check}: ${check.message}`);
  }
}

async function checkServer(config: MCPServerConfig, checks: Check[]): Promise<void> {
  const server = config.name;
  const record = (check: string, ok: boolean, message: string) => {
    checks.push({ server, check, ok, message });
  };

  let resolved: MCPServerConfig;
  try {
    resolved = resolveConfigEnvironment(config);
  } catch (error) {
    const variable = error instanceof Error
      ? /^Required environment variable (\w+) is not set$/.exec(error.message)?.[1]
      : undefined;
    record('environment', false, variable
      ? `Set the missing environment variable ${variable} before running the CLI.`
      : 'Check environment variable references in the configuration.');
    return;
  }
  record('environment', true, 'Environment references resolved.');

  if (isHttpConfig(resolved)) {
    if (!['http:', 'https:'].includes(new URL(resolved.url).protocol)) {
      record('connection', false, 'Use an HTTP or HTTPS MCP endpoint URL.');
      return;
    }
    const auth = resolved.auth;
    if (
      (auth?.type === 'bearer' && !auth.token.trim()) ||
      (auth?.type === 'oauth-client-credentials' &&
        (!auth.clientId.trim() || !auth.clientSecret.trim()))
    ) {
      record('auth', false, 'Set nonempty credentials for the configured authentication method.');
      return;
    }
  }

  const http = isHttpConfig(config);
  let tools: MCPTool[];
  try {
    // Keep child stderr and untrusted response bodies out of both output formats.
    tools = await introspectMCPServer(config, 'ignore');
  } catch (error) {
    const connecting = error instanceof MCPConnectionError;
    const cause = connecting ? error.cause : error;
    const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
    if (
      !http && connecting && typeof code === 'string' &&
      /^(ENOENT|EACCES|EPERM|ENOTDIR|ENOEXEC|ERR_INVALID_ARG_VALUE)$/.test(code)
    ) {
      record('executable', false, 'Cannot start the command. Check installation, PATH, execute permissions and cwd.');
    } else if (http && (
      code === 401 || code === 403 ||
      (cause instanceof Error && /\b(401|403|unauthorized|forbidden|oauth|issuer|invalid_client|invalid_token)\b/i.test(cause.message))
    )) {
      record('auth', false, 'Authentication or authorization failed. Check tokens, headers, OAuth issuer and scopes.');
    } else if (connecting) {
      record('connection', false, http
        ? 'Check endpoint URL, transport, network access and authentication settings.'
        : 'Check command arguments, credentials and that the server speaks MCP over stdio.');
    } else {
      record('tools', false, 'Tool discovery failed. Check tools/list support and permissions.');
    }
    return;
  }

  // Successful startup checks the actual command, including the server's cwd and PATH.
  if (!http) record('executable', true, 'Server command started.');
  record('connection', true, `Connected over ${config.type ?? 'stdio'}.`);
  if (http) record('auth', true, 'Server allowed discovery with the configured access.');
  checks.push({
    server,
    check: 'tools',
    ok: tools.length > 0,
    message: tools.length > 0
      ? `Discovered ${tools.length} tool(s).`
      : 'No tools available. Check filters and permissions or generate with --allow-empty.',
    toolCount: tools.length,
  });
}

export async function doctor(options: DoctorOptions): Promise<void> {
  let document: MCPConfigDocument;
  try {
    document = await loadConfigDocument(options.config);
  } catch {
    return report([{
      check: 'config', ok: false,
      message: 'Check that --config points to readable JSON with a valid MCP server or mcpServers map.',
    }], options.json);
  }

  let configs: MCPServerConfig[];
  try {
    configs = selectServerConfigs(document, options);
  } catch {
    return report([{
      check: 'config', ok: false,
      message: 'Select one configured server with --server <name> or use --all, not both.',
    }], options.json);
  }

  const checks: Check[] = [{ check: 'config', ok: true, message: 'Valid MCP configuration.' }];
  for (const config of configs) await checkServer(config, checks);
  report(checks, options.json);
}
