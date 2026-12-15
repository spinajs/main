import { fileURLToPath } from 'node:url';

/**
 * The package's migrations as the suites import them. The default directories also scan lib/, whose built copies are
 * other classes of the same names: DI warns about each, and the scan lists every migration twice.
 */
export const SRC_MIGRATION_DIRS = { migrations: [fileURLToPath(new URL('../../src/migrations', import.meta.url))] };
