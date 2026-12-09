import type { Root } from 'mdast';
import { parseMarkdown } from '@docs-platform/model/content-rules';
import { describe, expect, it } from 'vitest';
import { remarkAlerts } from '../src/markdown/remark-alerts.ts';

function run(markdown: string): Root {
  const tree = parseMarkdown(markdown);
  remarkAlerts()(tree);
  return tree;
}

describe('remarkAlerts', () => {
  it('renders a GitHub alert as a Starlight aside of the mapped kind titled with the GitHub word', () => {
    const [aside] = run('> [!CAUTION]\n> `erase()` deletes the rows.\n').children;
    expect(aside?.data).toMatchObject({ hName: 'aside', hProperties: { className: ['starlight-aside', 'starlight-aside--danger'], ariaLabel: 'Caution' } });
  });

  it('keeps the body blocks inside the aside content', () => {
    const json = JSON.stringify(run('> [!TIP]\n> Start from `defaultMiddlewares()`.\n>\n> ```ts\n> const a = 1;\n> ```\n'));
    expect(json).toContain('starlight-aside__content');
    expect(json).toContain('"type":"code"');
    expect(json).not.toContain('[!TIP]');
  });

  it('leaves plain quotes untouched', () => {
    expect(run('> A quote.\n').children[0]?.type).toBe('blockquote');
  });
});
