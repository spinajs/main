import { describe, expect, it } from 'vitest';
import { matchesFilter, readFilter, resultText, writeFilter } from '../src/scripts/filter.ts';

const VALUES = ['', 'Core', 'Driver'];

describe('readFilter and writeFilter', () => {
  it('reads the value and the text from the address', () => {
    expect(readFilter('?kind=Driver&q=orm+sql', 'kind', VALUES)).toEqual({ value: 'Driver', text: 'orm sql' });
  });

  it('shows all for a value the row does not have', () => {
    expect(readFilter('?kind=Nothing', 'kind', VALUES)).toEqual({ value: '', text: '' });
    expect(readFilter('', 'kind', VALUES)).toEqual({ value: '', text: '' });
  });

  it('writes only what is set and keeps other parameters', () => {
    expect(writeFilter('?ref=mail', 'kind', { value: 'Core', text: 'a & b' })).toBe('?ref=mail&kind=Core&q=a+%26+b');
    expect(writeFilter('?kind=Core&q=orm', 'kind', { value: '', text: 'orm' })).toBe('?q=orm');
    expect(writeFilter('?kind=Core&q=orm', 'kind', { value: '', text: '' })).toBe('');
  });
});

describe('matchesFilter', () => {
  const item = { value: 'Driver', text: '@spinajs/orm-postgres PostgreSQL driver' };

  it.each([
    [{ value: '', text: '' }, true],
    [{ value: 'Driver', text: '' }, true],
    [{ value: 'Core', text: '' }, false],
    [{ value: '', text: 'POSTGRES' }, true],
    [{ value: '', text: ' driver  orm ' }, true],
    [{ value: '', text: 'orm mysql' }, false],
    [{ value: 'Core', text: 'orm' }, false],
  ])('%o gives %s', (filter, expected) => {
    expect(matchesFilter(filter, item)).toBe(expected);
  });

  it('finds an item by each of its values', () => {
    const both = { value: 'error,warning', text: 'DI002' };
    expect(['error', 'warning', 'info'].map((value) => matchesFilter({ value, text: '' }, both))).toEqual([true, true, false]);
  });
});

it('says how many are left, and names the filter that found nothing', () => {
  expect(resultText(147, 147, 'packages', { value: '', text: '' })).toBe('147 packages');
  expect(resultText(1, 147, 'packages', { value: '', text: 'pglite' })).toBe('1 of 147 packages');
  expect(resultText(0, 147, 'packages', { value: '', text: ' xyz ' })).toBe('No packages match “xyz”.');
  expect(resultText(0, 12, 'examples', { value: 'HTTP', text: 'bcrypt' })).toBe('No examples in HTTP match “bcrypt”.');
  expect(resultText(0, 12, 'examples', { value: 'HTTP', text: '' })).toBe('No examples in HTTP.');
});
