import { join, normalize, resolve } from 'path';

/** Where migrations are scanned when `system.dirs.migrations` is empty: one dir per build layout a project may have. */
export function defaultMigrationDirs(cwd: string = process.cwd()): string[] {
  return ['src', 'lib', 'dist', 'build', '.'].map((d) => resolve(normalize(join(cwd, d, 'migrations'))));
}
