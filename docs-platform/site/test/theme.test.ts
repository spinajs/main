import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { CODE_COLORS } from '../src/theme/code-theme.ts';
import { DIAGRAM_COLORS } from '../src/theme/diagram-theme.ts';

const css = await readFile(new URL('../src/theme/theme.css', import.meta.url), 'utf8');
const light = colorsIn(':root,');
const themes = { light, dark: { ...light, ...colorsIn("[data-theme='dark'],") } };

const PAGE = ['bg', 'surface', 'selected'];
const CODE = ['code-bg', 'code-bar', 'code-mark-bg', 'code-add-bg', 'code-del-bg'];

const TEXT: Record<string, readonly string[]> = {
  text: [...PAGE, 'note-bg', 'caution-bg', 'danger-bg'],
  'text-muted': [...PAGE, 'note-bg', 'caution-bg', 'danger-bg'],
  'text-soft': PAGE,
  link: [...PAGE, 'note-bg', 'caution-bg', 'danger-bg'],
  caution: ['bg', 'caution-bg'],
  danger: ['bg', 'danger-bg'],
  'inverse-text': ['inverse-bg', 'link'],
  'code-text': CODE,
  'code-command': ['code-bg'],
  'code-muted': CODE,
  'code-soft': CODE,
  'code-accent': CODE,
  'code-string': CODE,
  'code-danger': ['code-bg', 'code-bar', 'code-del-bg'],
};
// Large text and the marks of a control.
const LARGE: Record<string, readonly string[]> = {
  'headline-soft': ['bg', 'surface'],
  'accent-ui': PAGE,
  'control-line': ['bg', 'surface'],
};

describe.each(Object.entries(themes))('%s theme', (_, colors) => {
  it.each(pairs(TEXT))('%s on %s reaches 4.5:1', (front, back) => {
    expect(contrast(colors[front], colors[back])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(pairs(LARGE))('%s on %s reaches 3:1', (front, back) => {
    expect(contrast(colors[front], colors[back])).toBeGreaterThanOrEqual(3);
  });
});

it('gives the highlighter the code colours of theme.css', () => {
  for (const [name, value] of Object.entries(CODE_COLORS)) expect(light[`code-${name}`], name).toBe(value);
});

it.each(['dark', 'light'] as const)('gives the %s diagrams the colours of theme.css', (theme) => {
  for (const [name, value] of Object.entries(DIAGRAM_COLORS[theme])) expect(themes[theme][name], name).toBe(value);
});

function colorsIn(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const block = css.slice(start, css.indexOf('}', start));
  return Object.fromEntries([...block.matchAll(/--docs-([\w-]+): (#[0-9a-f]{6})/g)].map((match) => [match[1] ?? '', match[2] ?? '']));
}

function pairs(table: Record<string, readonly string[]>): [string, string][] {
  return Object.entries(table).flatMap(([front, backs]) => backs.map((back): [string, string] => [front, back]));
}

function contrast(front: string | undefined, back: string | undefined): number {
  const [high = 0, low = 0] = [luminance(front), luminance(back)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

/** WCAG 2 relative luminance. */
function luminance(hex: string | undefined): number {
  if (hex === undefined) throw new Error('theme.css has no such colour');
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
