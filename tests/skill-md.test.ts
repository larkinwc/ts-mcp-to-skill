import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CUSTOM_CONTENT_END,
  CUSTOM_CONTENT_START,
  extractCustomContent,
  generateSkillMd,
  validateTemplate,
} from '../src/generator/skill-md';

test('renders the body once without expanding tool data or custom instructions', () => {
  const markdown = generateSkillMd(
    'Example Server',
    [{ name: 'echo', inputSchema: {}, description: 'Literal {{exec}} and $&' }],
    '1.2.3',
    'Keep {{tools}} here',
    '# {{server}} v{{version}}\n{{tools}}\n{{exec}} --list'
  );
  assert.match(markdown, /^---\nname: "example-server"/);
  assert.ok(markdown.includes([
    '---',
    '',
    '# Example Server v1.2.3',
    '- `echo`: Literal {{exec}} and $&',
    'npx -y mcp-to-skill@1.2.3 exec --list',
  ].join('\n')));
  assert.doesNotMatch(markdown, /## Usage Pattern/);
  assert.equal(extractCustomContent(markdown), 'Keep {{tools}} here');
});

test('rejects missing tools, expressions and duplicate managed markers', () => {
  assert.throws(() => validateTemplate('{{server}}'), /\{\{tools\}\}/);
  assert.throws(() => validateTemplate('\uFEFF---\r\nname: other\r\n---\r\n{{tools}}'), /frontmatter/);
  assert.throws(() => validateTemplate('{{tools}} {{server.toLowerCase()}}'), /Unknown/);
  for (const marker of [CUSTOM_CONTENT_START, CUSTOM_CONTENT_END]) {
    assert.throws(() => validateTemplate(`{{tools}} ${marker}`), /markers/);
  }
});
