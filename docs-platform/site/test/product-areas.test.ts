import { readdir, readFile } from 'node:fs/promises';
import { parseIndexGroups } from '@docs-platform/model/index-groups';
import { expect, it } from 'vitest';
import { packageAreas } from '../src/content/package-index.ts';
import { AREA_CARDS } from '../src/product/home/areas.ts';

// The headline of the band says "Nine areas."
const HEADLINE_COUNT = 9;

const docs = new URL('../../../docs/', import.meta.url);
const areas = packageAreas(parseIndexGroups(await readFile(new URL('README.md', docs), 'utf8')));

it('has a card for each area of docs/README.md, as many as the headline says', () => {
  expect(AREA_CARDS.map(({ id }) => id).toSorted()).toEqual(areas.map(({ id }) => id).toSorted());
  expect(areas).toHaveLength(HEADLINE_COUNT);
});

it.each(AREA_CARDS)('names only packages of the area on the card $name', ({ id, packages }) => {
  const known = areas.find((area) => area.id === id)?.packages.map(({ name }) => name) ?? [];
  expect(packages.filter((name) => !known.includes(name))).toEqual([]);
});

it("has no What's new page of another major: the product page describes version 4", async () => {
  const pages = (await readdir(docs)).filter((name) => name.startsWith('whats-new-'));
  expect(pages.filter((name) => !name.startsWith('whats-new-4.'))).toEqual([]);
});
