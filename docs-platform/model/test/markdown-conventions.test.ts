import type { Blockquote, Code, Paragraph } from 'mdast';
import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '../src/content-rules.ts';
import { codeTitle, isSafeTitle, parseFileTree, readAlert, readPageStatus, readStatusLine, statusLabel, validateConventions } from '../src/markdown-conventions.ts';

function blockquote(markdown: string): Blockquote {
  const node = parseMarkdown(markdown).children[0];
  if (node?.type !== 'blockquote') throw new Error('expected a blockquote');
  return node;
}

function paragraph(markdown: string): Paragraph {
  const node = parseMarkdown(markdown).children[0];
  if (node?.type !== 'paragraph') throw new Error('expected a paragraph');
  return node;
}

function code(markdown: string): Code {
  const node = parseMarkdown(markdown).children[0];
  if (node?.type !== 'code') throw new Error('expected a code block');
  return node;
}

describe('readAlert', () => {
  it('maps the five GitHub markers to four callout kinds and keeps the GitHub word', () => {
    const read = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'].map((marker) => {
      const alert = readAlert(blockquote(`> [!${marker}]\n> Body.\n`));
      return [alert?.kind, alert?.label];
    });
    expect(read).toEqual([['note', 'Note'], ['tip', 'Tip'], ['note', 'Important'], ['caution', 'Warning'], ['danger', 'Caution']]);
  });

  it('accepts a lower-case marker as GitHub does', () => {
    expect(readAlert(blockquote('> [!warning]\n> Body.\n'))?.kind).toBe('caution');
  });

  it('drops the marker line and keeps every body block', () => {
    const alert = readAlert(blockquote('> [!TIP]\n> First line.\n>\n> ```ts\n> const a = 1;\n> ```\n'));
    expect(alert?.children.map((node) => node.type)).toEqual(['paragraph', 'code']);
    expect(alert?.children[0]).toMatchObject({ children: [{ type: 'text', value: 'First line.' }] });
  });

  it('reads a marker line that ends with CRLF', () => {
    const alert = readAlert(blockquote('> [!NOTE]\r\n> Body.\r\n'));
    expect(alert?.kind).toBe('note');
    expect(alert?.children).toMatchObject([{ children: [{ type: 'text', value: 'Body.' }] }]);
  });

  it('leaves a plain quote and a marker followed by text alone', () => {
    expect(readAlert(blockquote('> Just a quote.\n'))).toBeUndefined();
    expect(readAlert(blockquote('> [!NOTE] inline title\n> Body.\n'))).toBeUndefined();
  });

  it('drops the hard break after a marker line', () => {
    expect(readAlert(blockquote('> [!NOTE]  \n> Body.\n'))?.children[0]).toMatchObject({ children: [{ type: 'text', value: 'Body.' }] });
  });
});

describe('codeTitle', () => {
  it('reads double- and single-quoted titles after other meta words', () => {
    expect(codeTitle(code('```ts sample title="src/models/invoice.ts"\nexport {};\n```\n').meta)).toBe('src/models/invoice.ts');
    expect(codeTitle("sample title='src/a.ts'")).toBe('src/a.ts');
    expect(codeTitle('sample')).toBeUndefined();
    expect(codeTitle(null)).toBeUndefined();
  });

  it('accepts only relative paths inside the project', () => {
    expect(['src/a.ts', 'Dockerfile', 'config/app.ts'].map(isSafeTitle)).toEqual([true, true, true]);
    expect(['../a.ts', '/abs.ts', 'C:/x.ts', 'src\\a.ts', 'src/./a.ts', ''].map(isSafeTitle)).toEqual([false, false, false, false, false, false]);
  });
});

describe('readStatusLine', () => {
  it('reads the three statuses and the length of the words to replace', () => {
    expect(readStatusLine(paragraph('Status: Experimental\n'))).toEqual({ status: 'experimental', prefixLength: 20 });
    expect(readStatusLine(paragraph('Status: Deprecated. Use `cfg()` instead.\n'))).toEqual({ status: 'deprecated', prefixLength: 20 });
    expect(readStatusLine(paragraph('Status: New in 4.1\n'))).toEqual({ status: 'new', since: '4.1', prefixLength: 18 });
    expect(readStatusLine(paragraph('Status: soon\n'))).toBeUndefined();
  });

  it('accepts a bare period and a sentence wrapped to the next line', () => {
    expect(readStatusLine(paragraph('Status: Deprecated.\n'))).toEqual({ status: 'deprecated', prefixLength: 19 });
    expect(readStatusLine(paragraph('Status: Experimental\nThe API may change.\n'))).toEqual({ status: 'experimental', prefixLength: 21 });
  });

  it('reads the page status below the title and labels it', () => {
    expect(readPageStatus('# Page\n\nStatus: New in 4.1\n\nText.\n')).toEqual({ status: 'new', since: '4.1' });
    expect(readPageStatus('# Page\n\nText.\n\n## A\n\nStatus: Experimental\n')).toBeUndefined();
    expect([statusLabel({ status: 'experimental' }), statusLabel({ status: 'deprecated' }), statusLabel({ status: 'new', since: '4.1' })]).toEqual(['Experimental', 'Deprecated', 'New in 4.1']);
  });
});

describe('parseFileTree', () => {
  it('reads indentation and box-drawing trees to the same entries', () => {
    const expected = [
      { name: 'my-app/', depth: 0, folder: true },
      { name: 'src/', depth: 1, folder: true },
      { name: 'app.ts', depth: 2, folder: false, comment: 'entry' },
      { name: 'package.json', depth: 1, folder: false },
    ];
    expect(parseFileTree('my-app/\n  src/\n    app.ts  # entry\n  package.json\n')).toEqual(expected);
    expect(parseFileTree('my-app/\n├── src/\n│   └── app.ts  # entry\n└── package.json\n')).toEqual(expected);
  });

  it('rejects tab indentation', () => {
    expect(() => parseFileTree('a/\n\tb.ts\n')).toThrow('indent tree lines with spaces, not tabs');
  });
});

describe('validateConventions', () => {
  it('reports each broken convention with its line', () => {
    const markdown = [
      '# Page',
      '',
      '> [!INFO]',
      '> Unknown marker.',
      '',
      '## Old API',
      '',
      'Status: Gone',
      '',
      '```ts title="../outside.ts"',
      'export {};',
      '```',
      '',
      '```ts title="a.ts"',
      'export {};',
      '```',
      '```ts title="a.ts"',
      'export {};',
      '```',
      '',
      '```tree',
      'src/',
      '      deep.ts',
      '```',
      '',
    ].join('\n');
    expect(validateConventions(markdown)).toEqual([
      { line: 3, rule: 'callout', message: 'unknown alert marker [!INFO]; use NOTE, TIP, IMPORTANT, WARNING or CAUTION' },
      { line: 8, rule: 'status', message: 'unknown status "Status: Gone"; use Experimental, Deprecated or New in <major>.<minor>, alone on the line or followed by ". "' },
      { line: 10, rule: 'code-title', message: 'title "../outside.ts" must be a relative path inside the project' },
      { line: 17, rule: 'tabs', message: 'tab title "a.ts" repeats in one group' },
      { line: 23, rule: 'tree', message: 'entry "deep.ts" is more than one level deeper than the line above' },
    ]);
  });

  it('accepts a page that follows every convention', () => {
    const markdown = '# Page\n\nStatus: Experimental\n\n> [!NOTE]\n> Fine.\n\n```ts sample title="src/a.ts"\nexport {};\n```\n```ts sample title="src/b.ts"\nexport {};\n```\n\n```tree\nsrc/\n  a.ts\n```\n';
    expect(validateConventions(markdown)).toEqual([]);
  });

  it('checks a status line only right below a heading and asks for plain text', () => {
    expect(validateConventions('# T\n\nText.\n\nStatus: Gone\n')).toEqual([]);
    expect(validateConventions('# T\n\n**Status:** Experimental\n')).toEqual([{ line: 3, rule: 'status', message: 'write "Status:" as plain text, without emphasis or code' }]);
  });

  it('checks an already parsed page the same way', () => {
    expect(validateConventions(parseMarkdown('# Page\n\n> [!INFO]\n> Unknown.\n'))).toEqual([
      { line: 3, rule: 'callout', message: 'unknown alert marker [!INFO]; use NOTE, TIP, IMPORTANT, WARNING or CAUTION' },
    ]);
  });
});
