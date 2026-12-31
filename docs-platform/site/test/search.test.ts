import { expect, it } from 'vitest';
import { addRecent, groupResults, readRecent } from '../src/scripts/search.ts';

const hit = (name: string) => ({ type: 'Doc', title: name, place: 'Docs', url: `/${name}/` });

it('groups the results by scope, the one with the best hit first, and counts what it leaves out', () => {
  const results = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
  const scopes = new Map([['a', 'packages'], ['b', 'docs'], ['c', 'packages'], ['d', 'packages']]);
  expect(groupResults(results, scopes, 2)).toEqual([
    { scope: 'packages', total: 3, results: [{ id: 'a' }, { id: 'c' }] },
    { scope: 'docs', total: 1, results: [{ id: 'b' }] },
  ]);
});

it('keeps the last three pages, each once', () => {
  const stored = ['a', 'b', 'a', 'c', 'd'].reduce((text, name) => addRecent(text, hit(name)), '');
  expect(readRecent(stored)).toEqual([hit('d'), hit('c'), hit('a')]);
});

it('reads only pages of the site', () => {
  expect(readRecent('')).toEqual([]);
  expect(readRecent('Doc\tA\tDocs\tjavascript:alert(1)\nDoc\tB\tDocs\t//other.test/')).toEqual([]);
});
