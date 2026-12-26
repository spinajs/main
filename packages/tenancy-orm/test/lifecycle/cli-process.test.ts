import 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testManifest } from '@spinajs/testing';

import { recordKnownBridges } from '../../src/lifecycle/known-bridges.js';
import { requireRow } from '../../src/lifecycle/record.js';
import { seedTenant } from '../support/tenants.js';
import { bootRowApp } from './support/app.js';

const ROOT = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const CLI = join(ROOT, 'packages', 'cli', 'lib', 'cli.js');
// Below the workspace's node_modules: a module written there resolves @spinajs/* as an application's does, and git ignores it.
const SCRATCH = join(ROOT, 'node_modules', '.cache');
const APP = 'tenancy-orm-cli-app';

/** A data part the application registers; it writes down every purge it runs. */
const PROBE_PART = `import { appendFileSync } from 'node:fs';
import { DI } from '@spinajs/di';
import { TenantDataPart, currentTenant } from '@spinajs/tenancy';

class ProbePart extends TenantDataPart {
  name = 'probe';
  order = 1;
  module = 'spinajs-test:probe';
  async purge(context) {
    appendFileSync(process.env.PROBE_FILE, context.tenant.id + '@' + (currentTenant()?.id ?? '-') + '\\n');
  }
}
DI.register(ProbePart).as(TenantDataPart);
`;

interface AppOptions {
  readonly manifest?: boolean;
  /** The config file imports the ORM driver, and with it the fs package, before the command files load. */
  readonly driver?: boolean;
  readonly imports?: readonly string[];
  readonly fs?: object;
}

const configOf = (database: string, cli: string, { manifest = false, driver = true, imports = [], fs }: AppOptions): string => `export default ${JSON.stringify({
  logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
  db: { DefaultConnection: 'lc', StrictTableCheck: false, MigrationCheck: 'off', Connections: [{ Driver: 'orm-driver-sqlite', Filename: database, Name: 'lc' }], Aliases: { tenancy: 'lc' } },
  tenancy: { registry: 'DbTenantRegistry', registryCacheMs: 0, lifecycle: { drainMs: 0 } },
  ...(fs === undefined ? {} : { fs }),
  system: { dirs: { cli: [cli] }, cli: { imports }, ...(manifest ? { manifest: { mode: 'require', path: 'app.manifest.json' } } : {}) },
})};
${driver ? "import '@spinajs/orm-sqlite';" : ''}
`;

/** The manifest the build writes for this app: its packages, the one command used here, and, built after the bridge file, that file. */
function manifestOf(app: string, withBridgeFile: boolean): string {
  const scope = join(ROOT, 'node_modules', '@spinajs');
  const packages = readdirSync(scope)
    .filter((name) => existsSync(join(scope, name, 'lib', 'index.js')))
    .map((name) => ({ name: `@spinajs/${name}`, version: '0.0.0', entry: 'lib/index.js', fragment: 'lib/manifest.fragment.json', outDir: 'lib' }));
  const command = { name: 'tenant:delete', className: 'TenantDeleteCommand', options: [], arguments: [], source: { file: 'src/cli/commands/tenant-delete.ts', line: 1, col: 1, package: '@spinajs/tenancy-orm' } };
  const manifest = testManifest({
    app: { name: APP, version: '0.0.0', root: app, outDir: 'lib' },
    packages,
    commands: [command],
    ...(withBridgeFile ? { scanFiles: [{ section: 'commands' as const, source: { file: 'lib/cli/bridges.js', line: 1, col: 1, package: APP } }] } : {}),
  });
  return JSON.stringify(manifest, null, 2);
}

describe('tenant:delete in a real spinajs process', function () {
  this.timeout(300_000);
  let app: string;
  let database: string;
  let probe: string;

  const spinajs = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: app, encoding: 'utf8', timeout: 180_000, env: { ...process.env, WORKSPACE_ROOT_PATH: ROOT, PROBE_FILE: probe } });
  const deletion = () => spinajs('tenant:delete', 'acme', '--reason', 'contract ended', '--confirm', 'acme');

  const stateOf = async (id: string): Promise<string> => {
    const booted = await bootRowApp({}, undefined, database);
    try {
      return (await requireRow(id)).state;
    } finally {
      await booted.dispose();
    }
  };

  // The part runs at its own step and again in parts:verify, each time inside the tenant's scope.
  const purges = (): string[] => [...new Set(readFileSync(probe, 'utf-8').split('\n').filter((line) => line !== ''))];

  const write = (manifest: 'none' | 'with-file' | 'stale', bridgeFile: boolean): void => {
    writeFileSync(join(app, 'config', 'app.js'), configOf(database, join(app, 'lib', 'cli'), { manifest: manifest !== 'none' }));
    if (manifest !== 'none') writeFileSync(join(app, 'app.manifest.json'), manifestOf(app, manifest === 'with-file'));
    if (bridgeFile) writeFileSync(join(app, 'lib', 'cli', 'bridges.js'), "import '../probe-part.js';\n");
  };

  beforeEach(async () => {
    mkdirSync(SCRATCH, { recursive: true });
    app = mkdtempSync(join(SCRATCH, 'tenancy-orm-cli-'));
    database = join(app, 'app.sqlite');
    probe = join(app, 'probe.log');
    mkdirSync(join(app, 'config'));
    mkdirSync(join(app, 'lib', 'cli'), { recursive: true });
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: APP, version: '0.0.0', type: 'module' }));
    writeFileSync(join(app, 'lib', 'probe-part.js'), PROBE_PART);

    const booted = await bootRowApp({}, undefined, database);
    try {
      // a tenant with no bridge list on its row, and the installation's record of the serving application
      await seedTenant({ id: 'acme', state: 'suspended' });
      await recordKnownBridges(['spinajs-test:probe'], Date.now());
    } finally {
      await booted.dispose();
    }
  });

  afterEach(() => {
    rmSync(app, { recursive: true, force: true });
  });

  it('lists the tenants in a real spinajs process', () => {
    write('none', false);
    const run = spinajs('tenant:list');
    expect(run.status, run.stderr || run.stdout).to.eq(0);
    expect(run.stdout).to.include('acme  suspended  acme  -  -  acme');
    expect(run.stdout).to.include('1 tenant(s)');
  });

  it('refuses a second tenant id instead of ignoring it, and changes nothing', async () => {
    write('none', false);
    const run = spinajs('tenant:resume', 'acme', 'globex');
    expect(run.status, run.stdout).to.not.eq(0);
    expect(await stateOf('acme')).to.eq('suspended');
  });

  it('passes --rolled-back of tenant:migrate-resolve through to the lifecycle, which refuses a tenant without a schema', () => {
    write('none', false);
    const run = spinajs('tenant:migrate-resolve', 'acme', 'Invoice_2026_12_05_00_00_00', '--rolled-back');
    expect(run.status, run.stdout).to.not.eq(0);
    expect(`${run.stdout}${run.stderr}`).to.include('tenant "acme" has no schema of its own').and.not.include('give exactly one of');
  });

  it('refuses the deletion of a tenant with no list when the CLI lacks a bridge the installation has, and removes nothing (READ-H-4)', async () => {
    write('none', false);
    const run = deletion();
    expect(run.status, run.stdout).to.not.eq(0);
    expect(run.stderr).to.include('tenant "acme" was served with spinajs-test:probe, which this process did not import');
    expect(await stateOf('acme')).to.eq('suspended');
    expect(existsSync(probe)).to.eq(false);
  });

  it('deletes the tenant, its part included, when the application imports the bridge from a file of its own system.dirs.cli', async () => {
    write('none', true);
    const run = deletion();
    expect(run.status, run.stderr || run.stdout).to.eq(0);
    expect(run.stdout).to.include('deleted acme');
    expect(await stateOf('acme')).to.eq('deleted');
    expect(purges()).to.deep.eq(['acme@acme']);
  });

  it('with a manifest built after the bridge file was added: the CLI imports it and deletes the tenant (READ-H-5)', async () => {
    write('with-file', true);
    const run = deletion();
    expect(run.status, run.stderr || run.stdout).to.eq(0);
    expect(await stateOf('acme')).to.eq('deleted');
    expect(purges()).to.deep.eq(['acme@acme']);
  });

  it('with a stale manifest built before the bridge file: the file is not imported, and the deletion refuses and names the import (READ-H-5)', async () => {
    write('stale', true);
    const run = deletion();
    expect(run.status, run.stdout).to.not.eq(0);
    expect(run.stderr).to.include('tenant "acme" was served with spinajs-test:probe, which this process did not import');
    expect(run.stderr).to.include('the manifest built again after adding it');
    expect(await stateOf('acme')).to.eq('suspended');
    expect(existsSync(probe)).to.eq(false);
  });

  describe('with @spinajs/tenancy/fs imported', () => {
    const acmeFile = () => join(app, 'uploads', 'tenants', 'acme', 'docs', 'contract.pdf');
    const globexFile = () => join(app, 'uploads', 'tenants', 'globex', 'logo.png');

    const fsConfig = () => ({
      defaultProvider: 'exports',
      providers: [
        { service: 'fsNative', name: 'exports', basePath: join(app, 'exports') },
        { service: 'fsNative', name: 'uploads-shared', basePath: join(app, 'uploads') },
        { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared' },
      ],
    });

    /** 'dirs': one file in system.dirs.cli brings the driver and the bridges. 'imports': system.cli.imports names it. */
    const writeFilesApp = (setup: 'dirs' | 'imports', fs?: object): void => {
      const bridges = join(app, 'lib', ...(setup === 'dirs' ? ['cli'] : []), 'bridges.js');
      const probePart = setup === 'dirs' ? '../probe-part.js' : './probe-part.js';
      writeFileSync(bridges, ['@spinajs/orm-sqlite', '@spinajs/tenancy/fs', probePart].map((name) => `import '${name}';`).join(''));
      writeFileSync(join(app, 'config', 'app.js'), configOf(database, join(app, 'lib', 'cli'), { driver: false, imports: setup === 'imports' ? [bridges] : [], fs }));
    };

    beforeEach(() => {
      for (const file of [acmeFile(), globexFile()]) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, 'content');
      }
    });

    for (const setup of ['dirs', 'imports'] as const) {
      it(`removes the tenant's files from the disk, and no other tenant's, with the bridges in system.${setup === 'dirs' ? 'dirs.cli' : 'cli.imports'}`, async () => {
        writeFilesApp(setup, fsConfig());
        const run = deletion();
        expect(run.status, run.stderr || run.stdout).to.eq(0);
        expect(await stateOf('acme')).to.eq('deleted');
        expect(existsSync(acmeFile())).to.eq(false);
        expect(existsSync(globexFile())).to.eq(true);
      });
    }

    it('exports the tenant with its files', () => {
      writeFilesApp('dirs', fsConfig());
      const run = spinajs('tenant:export', 'acme', '--fs', 'exports', '--path', 'acme-final');
      expect(run.status, run.stderr || run.stdout).to.eq(0);
      expect(existsSync(join(app, 'exports', 'acme-final', 'manifest.json'))).to.eq(true);
      expect(readFileSync(join(app, 'exports', 'acme-final', 'files', 'uploads', 'docs', 'contract.pdf'), 'utf-8')).to.eq('content');
    });

    it('fs-rm on the backend removes what a deletion left on the disk, as docs/tenancy-orm/09-admin-cli.md says', () => {
      writeFilesApp('dirs', fsConfig());
      const run = spinajs('fs-rm', 'uploads-shared', 'tenants/acme');
      expect(run.status, run.stderr || run.stdout).to.eq(0);
      expect(existsSync(dirname(dirname(acmeFile())))).to.eq(false);
      expect(existsSync(globexFile())).to.eq(true);
    });

    it('deletes a tenant of an application that configures no provider of its own', async () => {
      writeFilesApp('dirs');
      const run = deletion();
      expect(run.status, run.stderr || run.stdout).to.eq(0);
      expect(await stateOf('acme')).to.eq('deleted');
    });
  });
});
