import { expect, it } from 'vitest';
import { pathQuery } from '../src/scripts/not-found.ts';

it.each([
  ['/http/14-route-middlewares/', 'http route middlewares'],
  ['/http/routing', 'http routing'],
  ['/packages/orm', 'orm'],
  ['/docs/di/', 'di'],
  ['/docs/http/README.md', 'http'],
  ['/orm-postgres/02-extending-the-driver.md', 'orm-postgres extending the driver'],
  ['/http/route%20arguments', 'http route arguments'],
  ['/http/100%', 'http 100%'],
  ['/packages', 'packages'],
  ['/', ''],
])('reads the words of %s', (path, query) => {
  expect(pathQuery(path)).toBe(query);
});
