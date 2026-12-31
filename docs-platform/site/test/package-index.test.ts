import { parseIndexGroups } from '@docs-platform/model/index-groups';
import { describe, expect, it } from 'vitest';
import { kindCounts, packageAreas, toolsLast } from '../src/content/package-index.ts';

const areas = packageAreas(
  parseIndexGroups(`# Docs

## Start here

| Page | What it covers |
| --- | --- |
| [New](whats-new-4.0.md) | News |
| [Examples](examples/README.md) | Samples |

## Data & storage

Models and drivers.

| Package | What it covers | Kind |
| --- | --- | --- |
| [\`@spinajs/orm-mssql\`](orm-mssql/README.md) | SQL Server on \`mssql\` | Driver |
| [\`@spinajs/orm\`](orm/README.md) | Models | Core |

## Mail

| Package | What it covers | Kind |
| --- | --- | --- |
| [\`@spinajs/email-smtp\`](email-smtp/README.md) | SMTP | Driver |
`),
);

describe('packageAreas', () => {
  it('takes the sections that list packages, with the anchor of their heading on GitHub', () => {
    expect(areas.map(({ id, label, description }) => ({ id, label, description }))).toEqual([
      { id: 'data--storage', label: 'Data & storage', description: 'Models and drivers.' },
      { id: 'mail', label: 'Mail', description: undefined },
    ]);
    expect(areas[0]?.packages.map(({ name }) => name)).toEqual(['orm-mssql', 'orm']);
  });
});

it('puts the areas of tools after the others', () => {
  const [data, mail] = areas;
  const tools = packageAreas(parseIndexGroups('## Tools\n\n| Package | What | Kind |\n| --- | --- | --- |\n| [`@spinajs/cli`](cli/README.md) | Bin | Tooling |\n| [`@spinajs/di`](di/README.md) | Container | Core |\n'));
  expect(toolsLast([...tools, ...areas])).toEqual([data, mail, ...tools]);
});

it('counts the kinds that exist, in their fixed order', () => {
  expect(kindCounts(areas)).toEqual([
    { kind: 'Core', count: 1 },
    { kind: 'Driver', count: 2 },
  ]);
});
