import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const FIXTURES = resolve('test/fixtures/plugins');

/** What the `app` fixture has installed; every test that installs into `app` installs all of it, so the order of the test files does not matter. */
export const APP_PACKAGES: Record<string, string> = {
  '@fixture/broken': 'broken',
  '@fixture/foreign': 'foreign',
  '@fixture/misnamed': 'misnamed',
  '@fixture/odd-field': 'odd-field',
  '@fixture/one': 'one',
  '@fixture/outside': 'outside',
  '@fixture/two': 'two',
  '@fixture/unbuilt': 'unbuilt',
  '@fixture/with-fragment': 'with-fragment',
  'impostor-dep': 'impostor',
  'odd-field-dep': 'odd-field',
  'outside-dep': 'outside',
  'plain-dep': 'plain',
  'unlisted-plugin': 'unlisted',
};

/** Installs fixture packages under `<app>/node_modules` as junctions (`{ '@fixture/one': 'one' }`) and returns the app's folder. */
export function install(app: string, packages: Record<string, string>): string {
  const root = join(FIXTURES, app);
  for (const [name, dir] of Object.entries(packages)) {
    const link = join(root, 'node_modules', name);
    if (existsSync(link)) continue;
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(join(FIXTURES, dir), link, 'junction');
  }
  return root;
}
