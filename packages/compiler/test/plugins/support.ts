import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const FIXTURES = resolve('test/fixtures/plugins');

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
