import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

import { AccessResource, Parent } from '@spinajs/authz-orm';
import { runCliHooks } from '@spinajs/cli';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Column, Connection, Migration, Model, ModelBase, OrmMigration, Primary } from '@spinajs/orm';
import type { Orm, OrmDriver } from '@spinajs/orm';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { TenantCliHook } from '@spinajs/tenancy/cli';

// The bridge: covenant and contract hang under their tenant, whichever file of the process loads it first.
import '../../src/authz/index.js';
import { AuthzRebuildTenantGuard } from '../../src/authz/cli/rebuild-guard.js';
import { Tenant } from '../../src/index.js';
import { authzStack } from './support/stack.js';
import { Contract } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

// Decorated at load, before the stack boots in this process: its table comes with the migration below.
@Connection('default')
@Model('covenant')
@Tenant()
@AccessResource('covenant')
export class Covenant extends ModelBase<Covenant> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  @Parent('contract')
  public contract_id: number;

  public text: string;
}

@Migration('default')
export class TenancyAuthzGuardTest_2026_12_03_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('covenant', (table) => {
      table.int('Id').primaryKey();
      table.string('tenant_id', 64).notNull();
      table.int('contract_id').notNull();
      table.string('text', 64).notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('covenant');
  }
}

interface CliRun {
  Orm?: Orm;
  execute(type?: string): Promise<void>;
}
type CliRunClass = new () => CliRun;

const BOTH = ['covenant:9110>contract:9101@1', 'covenant:9110>tenant:acme@1', 'covenant:9120>contract:9102@1', 'covenant:9120>tenant:globex@1'];

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  const exitCode = process.exitCode;
  process.exitCode = undefined;
  console.log = (...a: unknown[]) => void out.push(a.join(' '));
  console.error = (...a: unknown[]) => void err.push(a.join(' '));
  return {
    out,
    err,
    code: () => process.exitCode,
    restore: () => {
      console.log = log;
      console.error = error;
      process.exitCode = exitCode;
    },
  };
}

describe('the authz bridge refuses a whole-table authz command inside a tenant', function () {
  this.timeout(60_000);

  let orm: Orm;
  let driver: OrmDriver;
  let Rebuild: CliRunClass;
  let Verify: CliRunClass;
  let io: ReturnType<typeof capture>;

  const links = async (): Promise<string[]> =>
    ((await driver.select<Array<Record<string, unknown>>>().from('authz_resource_ancestor').where('resource_type', 'covenant')) ?? [])
      .map((r) => `${String(r.resource_type)}:${String(r.resource_id)}>${String(r.ancestor_type)}:${String(r.ancestor_id)}@${Number(r.depth)}`)
      .sort();

  // What the Cli runs for `spinajs <name> <type> [options]`: the hooks around the command, sorted by order as the Cli sorts them.
  const spinajs = (command: CliRunClass, name: string, options: Record<string, unknown>, type: string): Promise<void> => {
    const hooks = [DI.resolve(AuthzRebuildTenantGuard), DI.resolve(TenantCliHook)].sort((a, b) => a.order - b.order);
    return runCliHooks(hooks, { name, options }, () => Object.assign(new command(), { Orm: orm }).execute(type));
  };

  before(async () => {
    ({ orm } = await authzStack());
    const connection = orm.Connections.get('default');
    if (!connection) throw new Error('no default connection');
    driver = connection;
    // The built commands of the installed package, as the Cli loads them from system.dirs.cli (no subpath exports them).
    const commands = new URL('./cli/commands/', import.meta.resolve('@spinajs/authz-orm'));
    ({ AncestorsRebuildCommand: Rebuild } = await import(new URL('ancestors-rebuild.js', commands).href));
    ({ AncestorsVerifyCommand: Verify } = await import(new URL('ancestors-verify.js', commands).href));
    await runAcrossTenants('fixture', async () => {
      await Contract.insert([
        { Id: 9101, tenant_id: 'acme', title: 'a' },
        { Id: 9102, tenant_id: 'globex', title: 'g' },
      ]);
      await Covenant.insert([
        { Id: 9110, tenant_id: 'acme', contract_id: 9101, text: 'a' },
        { Id: 9120, tenant_id: 'globex', contract_id: 9102, text: 'g' },
      ]);
    });
  });

  beforeEach(() => {
    io = capture();
  });

  afterEach(() => {
    io.restore();
  });

  it('refuses the two commands inside a tenant, and lets other commands and other scopes through', async () => {
    const guard = DI.resolve(AuthzRebuildTenantGuard);
    const ran: string[] = [];
    const run = (name: string): Promise<void> =>
      guard.aroundExecute({ name, options: {} }, () => {
        ran.push(name);
        return Promise.resolve();
      });
    for (const name of ['authz:ancestors-rebuild', 'authz:ancestors-verify']) {
      await expect(runInTenant('acme', () => run(name))).to.be.rejectedWith(
        InvalidOperation,
        `tenancy-orm: ${name} computes authz_resource_ancestor for every tenant at once; inside tenant acme it would read the rows of acme only`,
      );
    }
    await runInTenant('acme', () => run('authz:compile'));
    await run('authz:ancestors-rebuild');
    await runAcrossTenants('upgrade', () => run('authz:ancestors-verify'));
    expect(ran).to.deep.eq(['authz:compile', 'authz:ancestors-rebuild', 'authz:ancestors-verify']);
  });

  it("refuses --tenant before the command reads or writes anything, and leaves every tenant's links", async () => {
    expect(await links()).to.deep.eq(BOTH);
    await expect(spinajs(Rebuild, 'authz:ancestors-rebuild', { tenant: 'acme' }, 'covenant')).to.be.rejectedWith(InvalidOperation, 'inside tenant acme');
    await expect(spinajs(Verify, 'authz:ancestors-verify', { tenant: 'acme' }, 'covenant')).to.be.rejectedWith(InvalidOperation, 'inside tenant acme');
    expect(io.err).to.deep.eq([]);
    expect(io.out).to.deep.eq([]);
    expect(await links()).to.deep.eq(BOTH);
  });

  it('rebuilds the links of every tenant with --all-tenants', async () => {
    await driver.del().from('authz_resource_ancestor').where('resource_type', 'covenant');
    await spinajs(Rebuild, 'authz:ancestors-rebuild', { allTenants: 'upgrade' }, 'covenant');
    expect(io.err).to.deep.eq([]);
    expect(io.out).to.include('covenant: 4 rows');
    expect(await links()).to.deep.eq(BOTH);
  });

  it('with neither option a rebuild of a tenant type stops at its first read and changes nothing', async () => {
    await spinajs(Rebuild, 'authz:ancestors-rebuild', {}, 'covenant');
    expect(io.code()).to.eq(1);
    // contract or covenant, whichever table the rebuild reads first
    expect(io.err.join('\n')).to.match(/^tenancy-orm: select on tenant table (contract|covenant) of (Contract|Covenant) needs a tenant scope/);
    expect(await links()).to.deep.eq(BOTH);
  });
});
