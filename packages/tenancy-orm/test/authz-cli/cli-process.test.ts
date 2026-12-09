import 'mocha';
import { expect } from 'chai';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SYSTEM, runWithPrincipal } from '@spinajs/authz';
import { AUTHZ_RESOURCE_ANCESTOR_TABLE, AncestorRecord, rebuildNodes } from '@spinajs/authz-orm';
import type { AncestorRow } from '@spinajs/authz-orm';
import type { Orm, OrmDriver } from '@spinajs/orm';

import '../../src/authz/index.js';
import tenancyAuthz from '../../src/config/tenancy-authz.js';
import { Contract } from '../authz/support/models.js';
import { APP_AUTHZ, bootAuthzStack } from '../authz/support/stack.js';
import { everywhere } from '../support/scope.js';

const ROOT = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const CLI = join(ROOT, 'packages', 'cli', 'lib', 'cli.js');
// Below the workspace's node_modules: a module written there resolves @spinajs/* as an application's does, and git ignores it.
const SCRATCH = join(ROOT, 'node_modules', '.cache');
const SILENT = { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] };
const REASON = 'tenant ancestors after the upgrade';

const dbOf = (database: string) => ({ DefaultConnection: 'sqlite', StrictTableCheck: false, MigrationCheck: 'off', Connections: [{ Driver: 'orm-driver-sqlite', Filename: database, Name: 'sqlite' }], Aliases: { authz: 'default', tenancy: 'default' } });

// The application's model, with its decorators applied as compiled TypeScript applies them. The CLI does not load
// system.dirs.models but imports every file of system.dirs.cli: the model lives there, unexported, so it is no command.
const CONTRACT_MODEL = `import { AccessResource } from '@spinajs/authz-orm';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { Tenant } from '@spinajs/tenancy-orm';

class Contract extends ModelBase {}
Primary()(Contract.prototype, 'Id');
AccessResource('contract')(Contract);
Tenant()(Contract);
Model('contract')(Contract);
Connection('default')(Contract);
`;

const configOf = (database: string, cli: string): string => `export default ${JSON.stringify({ logger: SILENT, db: dbOf(database), system: { dirs: { cli: [cli] } } })};
import '@spinajs/orm-sqlite';
`;

let app: string | undefined;

// A root hook, registered after the stack's: it runs once the stack closed the database file (Windows keeps an open file).
after(() => {
  if (app !== undefined) rmSync(app, { recursive: true, force: true });
});

describe('authz:ancestors-* in a real spinajs process', function () {
  this.timeout(900_000);
  let orm: Orm;
  let cliDir: string;
  const refs = [
    { type: 'contract', id: '41' },
    { type: 'contract', id: '42' },
  ];

  // Not spawnSync: this process must keep running its event loop, or a read it just finished may still hold its shared
  // lock on the database file, and the CLI's write transaction fails with SQLITE_BUSY.
  const spinajs = (...args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...args, '--all-tenants', REASON], { cwd: app, timeout: 240_000, env: { ...process.env, WORKSPACE_ROOT_PATH: ROOT } });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  const driver = (): OrmDriver => {
    const d = orm.Connections.get('sqlite');
    if (d === undefined) throw new Error('the test stack has no sqlite connection');
    return d;
  };
  const contractLinks = async (): Promise<string[]> => {
    const rows = (await driver().select().from(AUTHZ_RESOURCE_ANCESTOR_TABLE).where('resource_type', 'contract')) as AncestorRow[];
    return rows.map((r) => `${r.resource_type}:${r.resource_id}>${r.ancestor_type}:${r.ancestor_id}@${Number(r.depth)}`).sort();
  };

  before(async () => {
    mkdirSync(SCRATCH, { recursive: true });
    app = mkdtempSync(join(SCRATCH, 'tenancy-orm-authz-cli-'));
    const database = join(app, 'app.sqlite');
    cliDir = join(app, 'cli');
    mkdirSync(join(app, 'config'));
    mkdirSync(cliDir);
    writeFileSync(join(cliDir, 'contract.js'), CONTRACT_MODEL);
    writeFileSync(join(app, 'config', 'app.js'), configOf(database, cliDir));
    // The same database file for this process and the CLI; this process imports the bridge, so its writes link the tenant.
    ({ orm } = await bootAuthzStack([tenancyAuthz.authz, APP_AUTHZ], { db: dbOf(database) }));
    await everywhere(() => Contract.insert([{ Id: 41, tenant_id: 'acme', title: 'a' }, { Id: 42, tenant_id: 'globex', title: 'g' }]));
  });

  it('without the bridge in system.dirs.cli, the rebuild stops, names the link and keeps it; --prune deletes it only with --allow-empty', async () => {
    rmSync(join(cliDir, 'tenancy.js'), { force: true });
    await runWithPrincipal(SYSTEM, () => everywhere(() => rebuildNodes(driver(), refs)));
    expect(await contractLinks()).to.deep.eq(['contract:41>tenant:acme@1', 'contract:42>tenant:globex@1']);

    const refused = await spinajs('authz:ancestors-rebuild', 'contract');
    expect(refused.status, refused.stdout).to.eq(1);
    expect(refused.stderr).to.include('contract: rows link to tenant, which no @Parent of contract names in this process');
    expect(await contractLinks()).to.deep.eq(['contract:41>tenant:acme@1', 'contract:42>tenant:globex@1']);

    // A process without the bridge computes no link for contract while the table holds some: a plain --prune is refused too.
    expect((await spinajs('authz:ancestors-rebuild', 'contract', '--prune')).status).to.eq(1);
    expect(await contractLinks()).to.deep.eq(['contract:41>tenant:acme@1', 'contract:42>tenant:globex@1']);

    const pruned = await spinajs('authz:ancestors-rebuild', 'contract', '--prune', '--allow-empty');
    expect(pruned.status, pruned.stderr || pruned.stdout).to.eq(0);
    expect(pruned.stdout).to.include('contract: 0 rows');
    expect(await contractLinks()).to.deep.eq([]);
  });

  it('with the bridge imported from a file of system.dirs.cli, verify lists the rows without their tenant link and the rebuild restores them', async () => {
    writeFileSync(join(cliDir, 'tenancy.js'), "import '@spinajs/tenancy-orm/authz';\n");
    // Rows written before the upgrade, or by a process without the bridge.
    await runWithPrincipal(SYSTEM, async () => {
      await AncestorRecord.destroy().where('resource_type', 'contract');
    });

    const verified = await spinajs('authz:ancestors-verify', 'contract');
    expect(verified.status, verified.stderr).to.eq(1);
    expect(verified.stdout).to.include('contract: missing contract:41>tenant:acme@1');
    expect(verified.stdout).to.include('contract: missing contract:42>tenant:globex@1');

    const rebuilt = await spinajs('authz:ancestors-rebuild', 'contract');
    expect(rebuilt.status, rebuilt.stderr || rebuilt.stdout).to.eq(0);
    expect(rebuilt.stdout).to.include('contract: 2 rows');
    expect(await contractLinks()).to.deep.eq(['contract:41>tenant:acme@1', 'contract:42>tenant:globex@1']);
  });
});
