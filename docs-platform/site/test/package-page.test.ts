import { describe, expect, it } from 'vitest';
import { splitAtFacts } from '../src/content/package-page.ts';

const h2 = (id: string): string => `<div class="sl-heading-wrapper level-h2"><h2 id="${id}">T</h2></div><p>${id}</p>`;

describe('splitAtFacts', () => {
  it.each([
    ['after Install', `<p>intro</p>${h2('install')}`, h2('features')],
    ['after an Install that is not the first section', h2('recipes') + h2('install'), h2('features')],
    ['above the first section when there is no Install', '<p>intro</p>', h2('features') + h2('usage')],
    ['at the top when a page starts with a section', '', h2('features')],
    ['at the end of a page without sections', '<p>intro</p>', ''],
    ['at the end when Install is the last section', h2('install'), ''],
  ])('puts them %s', (_, before, after) => {
    expect(splitAtFacts(before + after)).toEqual({ before, after });
  });
});
