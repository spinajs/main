import { describe, expect, it } from 'vitest';

import { toPlainText } from '../src/text/plain-text.ts';

describe('toPlainText', () => {
  it('drops code fences, link targets, html and decoration', () => {
    const markdown = [
      '## How it works',
      '',
      'Use `DI.register()` and [Lifetimes](04-lifetimes.md#x).',
      '',
      '```ts',
      'const secret = 1;',
      '```',
      '',
      '| a | b |',
      '<br/>**bold** snake_case',
    ].join('\n');
    expect(toPlainText(markdown)).toBe('How it works Use DI.register() and Lifetimes. a b bold snake_case');
  });

  it('reads GitHub alert markers as words', () => {
    expect(toPlainText('> [!WARNING]\n> Arrays replace the default.\n\n> [!caution]\n> `erase()` deletes rows.')).toBe('Warning: Arrays replace the default. Caution: erase() deletes rows.');
  });

  it('keeps a marker followed by text on the same line as text', () => {
    expect(toPlainText('> [!NOTE] text')).toBe('[!NOTE] text');
  });
});
