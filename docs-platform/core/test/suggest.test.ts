import { describe, expect, it } from 'vitest';

import { closestMatches } from '../src/tools/suggest.ts';

const IDS = ['di/01-registering-services', 'di/04-lifetimes', 'orm/08-transactions', 'di'];

describe('closestMatches', () => {
  it('finds a near miss', () => {
    expect(closestMatches('di/01-registering-service', IDS)[0]).toBe('di/01-registering-services');
  });

  it('matches the last segment without its number prefix', () => {
    expect(closestMatches('lifetimes', IDS)[0]).toBe('di/04-lifetimes');
  });

  it('caps the list', () => {
    expect(closestMatches('x', IDS, 2)).toHaveLength(2);
  });
});
