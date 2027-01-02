import { readFileSync } from 'node:fs';
import { usesDatabase } from './options.js';
import type { CreateOptions, Database } from './options.js';

export interface AppPackageJson {
  name: string;
  version: string;
  private: true;
  type: 'module';
  engines: { node: string };
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  overrides?: Record<string, string>;
}

const API = ['@spinajs/configuration', '@spinajs/di', '@spinajs/fs', '@spinajs/http', '@spinajs/log'];
const ORM = ['@spinajs/cli', '@spinajs/orm', '@spinajs/orm-cli'];
const DRIVERS: Record<Exclude<Database, 'none'>, string> = {
  sqlite: '@spinajs/orm-sqlite',
  postgres: '@spinajs/orm-postgres',
  mysql: '@spinajs/orm-mysql',
};
const FULL = [
  '@spinajs/authn',
  '@spinajs/authn-http',
  '@spinajs/authn-local',
  '@spinajs/authn-orm',
  '@spinajs/authn-session',
  '@spinajs/authz',
  '@spinajs/authz-http',
  '@spinajs/authz-rbac',
  '@spinajs/scheduler',
  '@spinajs/session-provider-db',
  '@spinajs/users',
  '@spinajs/util',
];
const TOOLS = ['@spinajs/cli', '@spinajs/compiler', '@spinajs/testing'];
const THIRD_PARTY_DEV: Record<string, string> = {
  '@types/mocha': '^10.0.1',
  '@types/node': '^24.19.5',
  mocha: '^10.2.0',
  typescript: '~5.9.2',
};

export const ownVersion = (): string => (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

const sorted = (record: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));

const pinned = (names: string[], version: string): Record<string, string> => Object.fromEntries(names.map((name) => [name, version]));

const BUILD = 'tsc -p tsconfig.json && spinajs build --fail-on-warning';

export function appScripts(options: CreateOptions): Record<string, string> {
  const orm = usesDatabase(options.template);
  return {
    build: BUILD,
    doctor: 'spinajs doctor --fail-on warning',
    test: `${BUILD} && tsc -p tsconfig.test.json && mocha "lib-test/**/*.test.js"`,
    start: 'node lib/index.js',
    dev: orm ? `${BUILD} && spinajs migrate-up && node lib/index.js` : `${BUILD} && node lib/index.js`,
    ...(orm ? { migrate: 'spinajs migrate-up', 'migrate:create': 'spinajs migrate-create --dir ./src/migrations --name' } : {}),
  };
}

/** The `engines.node` floor of every `@spinajs/*` package. */
export const NODE_FLOOR = '24.11.0';

export function supportsNode(version: string): boolean {
  const [major, minor] = version.split('.').map(Number);
  const [floorMajor, floorMinor] = NODE_FLOOR.split('.').map(Number);
  return major > floorMajor || (major === floorMajor && minor >= floorMinor);
}

export function appPackageJson(options: CreateOptions, version: string, name: string): AppPackageJson {
  const runtime = [...API];
  if (options.db !== 'none') runtime.push(...ORM, DRIVERS[options.db]);
  if (options.template === 'full') runtime.push(...FULL);
  // `spinajs migrate-up` is a deploy step, so a database app keeps the cli in its production install.
  const tools = TOOLS.filter((tool) => !runtime.includes(tool));
  return {
    name,
    version: '0.1.0',
    private: true,
    type: 'module',
    engines: { node: `>=${NODE_FLOOR}` },
    scripts: appScripts(options),
    dependencies: sorted(pinned(runtime, version)),
    devDependencies: sorted({ ...pinned(tools, version), ...THIRD_PARTY_DEV }),
  };
}
