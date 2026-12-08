export const FIXTURE_TRACKED: Record<string, string> = {
  'docs/README.md': [
    '# Fixture documentation',
    '',
    '## Start here',
    '',
    '| Page | What it covers |',
    '| --- | --- |',
    '| [What is new](whats-new-4.0.md) | News |',
    '| [Upgrading](upgrading/4.0.md) | Breaking changes |',
    '',
    '## Core',
    '',
    '| Package | What it covers |',
    '| --- | --- |',
    '| [`@spinajs/alpha`](alpha/README.md) | The alpha package |',
    '',
  ].join('\n'),
  'docs/whats-new-4.0.md': '# What is new in 4.x\n\nSee [upgrading](upgrading/4.0.md#breaking-changes).\n',
  'docs/upgrading/4.0.md': '# Upgrading to 4.0\n\n## Breaking changes\n\nText.\n',
  'docs/alpha/README.md': '# `@spinajs/alpha`\n\nStart with [the first page](01-first.md#configuration-1).\n\n```mermaid\nsequenceDiagram\n  Alice->>Bob: hello\n```\n',
  'docs/alpha/01-first.md':
    '# Configuration\n\nIntro.\n\n## Configuration\n\nSecond heading with the title text.\n\n## Details\n\nSee [beta](../beta/README.md), [source](../../packages/alpha/src/index.ts#L1) and [details](#details).\n',
  'docs/beta/README.md': '# `@spinajs/beta`\n\nNot listed in the index.\n',
  'packages/alpha/src/index.ts': 'export const alpha = 1;\n',
};

export const FIXTURE_UNTRACKED: Record<string, string> = {
  'docs/superpowers/plans/secret.md': '# Secret plan\n',
  'docs/plans/private.md': '# Private\n',
};
