import { unified } from '@astrojs/markdown-remark';
import { expect, it } from 'vitest';
import { remarkDiagnosticCodes } from '../src/markdown/remark-diagnostic-codes.ts';

const renderer = await unified({ smartypants: false, remarkPlugins: [remarkDiagnosticCodes] }).createRenderer({ syntaxHighlight: false });
const html = async (...lines: string[]): Promise<string> => (await renderer.render(lines.join('\n'), { frontmatter: {} })).code.replaceAll('\n', '');

it('puts the command below the code and makes a chip of each severity', async () => {
  const table = await html('| Code | Severity | Reported by | What it finds |', '| --- | --- | --- | --- |', '| [DI002](/di002/) | error / warning | `spinajs build`, `spinajs doctor` | A `cycle`. |');
  expect(table).toBe(
    '<table class="dp-codes"><thead><tr><th>Code</th><th>Severity</th><th>What it finds</th></tr></thead><tbody>' +
      '<tr data-filter="error,warning"><td><a href="/di002/">DI002</a> <span class="dp-codes__by">build, doctor</span></td>' +
      '<td><span class="dp-chips"><span class="dp-chip dp-chip--error">error</span><span class="dp-chip dp-chip--warning">warning</span></span></td>' +
      '<td>A <code>cycle</code>.</td></tr></tbody></table>',
  );
});

it('leaves a table with other columns alone', async () => {
  expect(await html('| Code | Severity |', '| --- | --- |', '| DI002 | error |')).toBe('<table><thead><tr><th>Code</th><th>Severity</th></tr></thead><tbody><tr><td>DI002</td><td>error</td></tr></tbody></table>');
});
