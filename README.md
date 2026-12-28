# mcp-to-skill

[![npm](https://img.shields.io/npm/v/mcp-to-skill)](https://www.npmjs.com/package/mcp-to-skill)
[![CI](https://github.com/larkinwc/ts-mcp-to-skill/actions/workflows/ci.yml/badge.svg)](https://github.com/larkinwc/ts-mcp-to-skill/actions/workflows/ci.yml)

Give Claude Code, Codex, or Cursor a searchable skill for an MCP server. The agent can start with a short description, open the tool list when it needs the skill, and run a tool through the CLI.

![A terminal turns a read-only filesystem server into a two-tool skill, previews the signatures and reads a launch checklist](examples/demo.gif)

[Quickstart](#quickstart) · [Context measurements](#how-much-context-does-it-save) · [Installation](#install-a-skill) · [Security](#security-and-troubleshooting) · [Recording script](examples/demo.tape)

## Quickstart

Use **Node.js 22.12+** and npm for the CLI. The reference servers in these examples require **Node.js 24+**. No API keys or accounts needed. Run from the repository root:

```bash
git clone https://github.com/larkinwc/ts-mcp-to-skill.git
cd ts-mcp-to-skill
npm ci
npm run build
node dist/index.js generate --mcp-config examples/files.json --output-dir test-output/notes
node dist/index.js exec --config test-output/notes/mcp-config.json --call-file examples/call.json
```

The first run downloads a pinned filesystem server. It runs in read-only mode with access to [one sample directory](examples/notes). The call reads `launch.txt` and returns the text **“Launch checklist: run tests, review docs, ship the skill.”**

**Before** — [MCP config](examples/files.json):

```json
{
  "name": "notes",
  "command": "npx",
  "args": ["-y", "@modelcontextprotocol/server-filesystem@2.6.0", "--read-only", "examples/notes"],
  "include": ["list_directory", "read_text_file"]
}
```

**After** — signatures in `test-output/notes/SKILL.md` (`*` required, `?` optional):

```text
read_text_file(path*:str, tail?:int, head?:int)
list_directory(path*:str)
```

To try your own server, run `node dist/index.js wizard`. It prompts for an existing config, server, new or empty destination, optional filters, and confirmation before connecting.

The commands below use `npx -y mcp-to-skill`. For features not yet on npm, substitute `node dist/index.js` from this checkout. Generated instructions pin the generator version; use the local CLI for those calls too until that version is published.

## How it works

```mermaid
flowchart LR
  C[MCP config] --> G[generate]
  M[MCP server] -->|tool discovery| G
  G --> S[SKILL.md]
  G --> T[tools.json]
  G --> F[mcp-config.json]
  S -->|instructions| A[Agent]
  A -->|JSON call| E[exec]
  F --> E
  E -->|live call| M
  T -->|offline snapshot| G
```

Generation writes instructions, connection settings, and a reviewable schema snapshot. It does **not** copy the server or its data. Tool calls still require the server, its credentials, and permission to run shell commands. Use `exec --describe` for a live schema.

Prefer a skill when you use a server occasionally or want a curated tool list. Prefer native MCP when your client already defers discovery, keeps sessions open for repeated calls, or needs resources, prompts, or interactive approvals. Each `exec` starts a new connection.

## How much context does it save?

These measurements compare loading every tool schema up front with loading just the generated skill frontmatter. The full skill is a separate cost when the agent opens it.

| Reference server | Tools | Full tool JSON | Frontmatter | Full SKILL.md | Initial reduction |
| --- | ---: | ---: | ---: | ---: | ---: |
| Filesystem 2.6.0 (read-only) | 10 | 2,012 | 29 | 1,606 | 98.56% |
| Memory 2.2.4 | 9 | 1,817 | 29 | 1,252 | 98.40% |
| Everything 2.5.1 | 16 | 1,711 | 29 | 1,361 | 98.31% |

Reproduce with the [pinned configs](examples/benchmarks.json):

```bash
node dist/index.js analyze --config examples/benchmarks.json --all --json
```

Counts use `o200k_base` on compact JSON (names, descriptions, input schemas) and the default Markdown template. Use `--encoding cl100k_base` for a different tokenizer or `--tools snapshot.json` for a single offline server. These are text measurements, not billing estimates: actual model tokenization, client discovery, tool arguments, results, and agent instructions differ. A small server's full skill can cost more than its schemas.

## Install a skill

```bash
node dist/index.js validate test-output/notes
node dist/index.js install test-output/notes --agent claude
```

Choose one destination. Installation copies the generated files, not a running server. It refuses existing skills unless you pass `--force` and leaves unrelated files alone.

| Agent | `--agent` | Project (default) | User (`--global`) |
| --- | --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/skills#where-skills-live) | `claude` | `.claude/skills/` | `~/.claude/skills/` |
| [Codex](https://developers.openai.com/codex/build-skills) | `codex` | `.agents/skills/` | `~/.agents/skills/` |
| [Cursor](https://cursor.com/docs/skills) | `cursor` | `.cursor/skills/` | `~/.cursor/skills/` |

All six installation paths are tested using temporary directories, not live agent sessions. Some agents also scan `.agents/skills/`; avoid duplicate installs. Relative server paths resolve from the execution working directory. Use absolute paths or an explicit `cwd` before installing globally.

## Generate a skill

Create `github-mcp.json` for a server you trust. Set `GITHUB_TOKEN` in your environment before live generation and execution. The skill keeps the reference, not the resolved token:

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": {
        "GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_TOKEN}"
      }
    }
  }
}
```

Generate the skill:

```bash
npx -y mcp-to-skill generate \
  --mcp-config github-mcp.json \
  --output-dir ./skills/github
```

Generated files:

```text
skills/github/
├── SKILL.md
├── mcp-config.json
└── tools.json
```

### Select tools

```bash
npx -y mcp-to-skill generate --mcp-config github-mcp.json \
  --include 'search_*,get_*,list_*' --exclude 'get_secret*' \
  --output-dir ./skills/github-search
```

Patterns are case-sensitive; only `*` is a wildcard. Exclusions win. You can also set `include` and `exclude` arrays on a server in JSON. If `include` is already configured, the flag may select a subset of those exact patterns, not add new ones. `include: []` denies everything.

The generated config applies the same policy to offline snapshots, live discovery, `--describe`, and direct calls. Use the **generated** config to execute. Filters are not an authorization boundary: anyone who can change the config or connect directly can bypass them.

### Customize the template

For a different layout, pass `--template body.md` to `generate` or `refresh`. The file contains Markdown without YAML frontmatter or managed custom markers. Example:

```markdown
# {{server}} tools (generator {{version}})

{{tools}}

Write the call as JSON, then use:
`{{exec}} --config "$SKILL_DIR/mcp-config.json" --call-file "/path/to/call.json"`
```

Only `{{tools}}` is required. Placeholders are plain text substitutions, not scripts. The generator adds frontmatter and custom instructions and saves the template as `template.md` for refresh and installation.

## Execute tools safely

Write the complete call payload to `call.json` rather than interpolating user-controlled values into a shell command:

```json
{
  "tool": "search_repositories",
  "arguments": {
    "query": "language:typescript mcp"
  }
}
```

```bash
npx -y mcp-to-skill exec \
  --config "./skills/github/mcp-config.json" \
  --call-file "./call.json"
```

Standard input is also supported:

```bash
npx -y mcp-to-skill exec \
  --config "./skills/github/mcp-config.json" \
  --call-stdin < "./call.json"
```

Other executor operations:

```bash
npx -y mcp-to-skill exec --config "./skills/github/mcp-config.json" --list
npx -y mcp-to-skill exec --config "./skills/github/mcp-config.json" --describe search_repositories
```

The legacy `--call '<json>'` form remains available for trusted, static payloads, but generated skills use `--call-file` so apostrophes, newlines, and other shell metacharacters remain data.

## Multiple servers

When a Claude Desktop-style configuration contains multiple servers, select one explicitly:

```bash
npx -y mcp-to-skill generate \
  --mcp-config claude_desktop_config.json \
  --server github \
  --output-dir ./skills/github
```

Or generate every server into a safe, normalized subdirectory:

```bash
npx -y mcp-to-skill generate \
  --mcp-config claude_desktop_config.json \
  --all \
  --output-dir ./skills
```

Names that normalize to the same skill directory are rejected rather than overwritten.

## HTTP, SSE, and authentication

Modern Streamable HTTP:

```json
{
  "name": "remote",
  "type": "http",
  "url": "https://example.com/mcp",
  "headers": {
    "X-Tenant": "${TENANT_ID}"
  },
  "auth": {
    "type": "bearer",
    "token": "${MCP_TOKEN}"
  }
}
```

Legacy SSE endpoints use `"type": "sse"`.

Machine-to-machine OAuth client credentials are supported through the MCP SDK:

```json
{
  "name": "remote",
  "type": "http",
  "url": "https://example.com/mcp",
  "auth": {
    "type": "oauth-client-credentials",
    "clientId": "${MCP_CLIENT_ID}",
    "clientSecret": "${MCP_CLIENT_SECRET}",
    "expectedIssuer": "https://auth.example.com",
    "scope": "mcp:tools"
  }
}
```

Set `expectedIssuer` to the trusted authorization server's exact issuer URL, which may differ from the MCP server URL. Older configurations without it still work but do not pin the issuer.

Literal values still work, but generation warns when likely secrets would be copied. Missing environment references fail with the variable name and never print its value.

## Inspect and generate offline

Capture a machine-readable snapshot:

```bash
npx -y mcp-to-skill inspect \
  --config remote-mcp.json \
  --output remote-tools.json
```

Generate without connecting to the server:

```bash
npx -y mcp-to-skill generate \
  --mcp-config remote-mcp.json \
  --tools remote-tools.json \
  --output-dir ./skills/remote \
  --json
```

Live introspection failures stop generation by default. Use `--allow-empty` only when a deliberately empty skill is required.

## Refresh a generated skill

Edit content only between the custom-content markers in `SKILL.md`, then refresh:

```bash
npx -y mcp-to-skill refresh ./skills/remote
```

Refresh re-introspects the server, updates `SKILL.md` and `tools.json`, preserves the marked custom instructions, and reports added, removed, and changed tools.

```bash
# Preview additions, removals and schema/description changes without writing
npx -y mcp-to-skill refresh ./skills/remote --dry-run --json

# Refresh now, then check every 60 seconds until Ctrl+C
npx -y mcp-to-skill refresh ./skills/remote --watch 60
```

`--watch` defaults to 30 seconds, skips unchanged tool sets after the first refresh and stops on errors. With `--json`, each update is one JSON line. It cannot be combined with `--allow-empty` or `--dry-run`. Refresh the installed directory or reinstall the updated copy.

Use an offline snapshot when the server is unavailable:

```bash
npx -y mcp-to-skill refresh ./skills/remote --tools remote-tools.json --json
```

For pre-0.3 skills without custom-content markers, refresh preserves the previous file as `SKILL.md.previous` before writing the managed template.

## Security and troubleshooting

- **Review before connecting.** A stdio config can launch a local program. Only use trusted commands, pinned packages and endpoints. Inspect server-provided descriptions and custom instructions before giving them to an agent.
- **Limit permissions at the server.** Prefer read-only modes and narrowly scoped credentials. Keep `${VARIABLE}` references in configuration, review generated files for secrets, and never commit literal tokens.
- **Separate offline validation from live discovery.** `validate` checks generated files, not server trust. `doctor` starts or connects to the server and lists tools without invoking any. It can perform OAuth discovery and token exchange.
- **Review changes.** A wildcard may match newly added tools. Preview changes with `refresh --dry-run` before using watch mode.

```bash
npx -y mcp-to-skill doctor --config github-mcp.json --json
npx -y mcp-to-skill validate ./skills/github --json
```

| Symptom | What to check |
| --- | --- |
| Missing variable or command | Export the named variable in the agent's environment. Check its `PATH`, `cwd`, and the server's Node requirement. |
| Connection or authorization failure | Check HTTP vs SSE, endpoint, scopes, token, and exact OAuth issuer URL. |
| Missing tools | Check `--server`, filters, and server permissions. Discovery follows every page; repeated cursors are reported as errors. |
| Snapshot belongs to another server | Run `inspect` again for the selected server. Named snapshots must match the config on generation and refresh. |
| Tool reports an error | `exec` exits nonzero on MCP tool errors. Inspect stderr and use `--describe` to check arguments. |
| Installed skill is stale | Refresh the installed directory, or review it before replacing generated files with `install --force`. |

## Migration to 0.3

Version 0.3 raises the runtime requirement from Node 18 to Node 22.12 and changes generation behavior:

- Introspection errors now fail instead of silently generating zero tools.
- Multi-server configurations require `--server` or `--all`.
- Generated skills include `tools.json`.
- Generated tool calls use `--call-file`.
- Skill names are normalized to lowercase, hyphenated identifiers with a 64-character limit.
- Refresh preserves content inside managed custom-content markers.

## Development

```bash
git clone https://github.com/larkinwc/ts-mcp-to-skill.git
cd ts-mcp-to-skill
npm ci
npm run typecheck
npm run lint
npm test
npm run build
```

Run the source CLI:

```bash
npx tsx src/index.ts --version
npx tsx src/index.ts generate \
  --mcp-config config.json \
  --output-dir ./skills/name
```

### Demo and releases

Regenerate the terminal recording with Node 24+, [VHS 2](https://github.com/charmbracelet/vhs) and FFmpeg from the repository root:

```bash
npm run build
vhs examples/demo.tape
```

The source and built CLI read `package.json` at runtime. Building or merging does **not** bump the version, publish to npm, or create a GitHub release. For a release, choose a semantic version with `npm version <version> --no-git-tag-version`, commit the manifest and lockfile together, then verify `npm pack` and `node dist/index.js --version`. Packing rebuilds the CLI. Publication and tagging are separate maintainer steps.

## License

MIT
