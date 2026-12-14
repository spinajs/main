import 'mocha';
import { expect } from 'chai';
import { ISOLATION_OPERATION_KINDS, tenantIsolation } from '@spinajs/testing-orm/tenancy';
import type { IsolationOperationKind, TenantIsolationReport } from '@spinajs/testing-orm/tenancy';

import { generateTenantRls, tenantRlsTables } from '../src/index.js';
import { Folder, Invoice, InvoiceLine, InvoiceTag } from './support/models.js';
import { ISOLATION_ORDER, bootMysql, bootPglite, bootPostgres, bootSqlite, isolationModels, isolationRows } from './support/isolation.js';
import type { Booted } from './support/isolation.js';
import { actingAs, bootPostgresRlsApp, bootRlsApp } from './support/rls-app.js';
import type { RlsApp } from './support/rls-app.js';
import { RlsInvoice, RlsMemo, declareRlsModels, forgetRlsModels } from './support/rls-models.js';

const TO_ONE_POPULATE = /^NotSupported: tenancy-orm: select on tenant table \S+ of \w+ populates the to-one relation /;
// Folder.Children is a @Recursive() has-many: the recursive part is not filtered by tenant until v4-td-03f-recursive-tenant.
const RECURSIVE_POPULATE = /^NotSupported: tenancy-orm: select on tenant table folder of Folder is a recursive query/;
const TENANT_COLUMN_WRITE = /^InvalidOperation: tenancy-orm: update of \w+ writes the tenant column tenant_id; a row never changes its tenant$/;
const RECURSIVE_BELONGS_TO = /^NotSupported: @Recursive\(\) is supported on a has-many relation only/;

/** The refusals allowed, by kind; any other refusal fails the suite. */
const ALLOWED_REFUSALS: ReadonlyMap<IsolationOperationKind, readonly RegExp[]> = new Map<IsolationOperationKind, readonly RegExp[]>([
  // By design: an insert that names another tenant.
  ['insert-foreign-tenant', [/^TenantMismatch: tenancy-orm: insert into /]],
  // Until v4-td-03c-row-mode-writes.
  ['upsert', [/^NotSupported: tenancy-orm: insert into /]],
  // A populated to-one relation, until v4-td-03a-to-one-join-tenant; by design, Invoice.Tags through a junction whose
  // tenant column Tag cannot show; and the test model Folder.Parent is a @Recursive() belongs-to, which the ORM refuses.
  ['populate', [TO_ONE_POPULATE, RECURSIVE_POPULATE, /^NotSupported: tenancy-orm: select on invoice_tag goes through model Tag/, RECURSIVE_BELONGS_TO]],
  ['populate-nested', [TO_ONE_POPULATE, RECURSIVE_POPULATE, RECURSIVE_BELONGS_TO]],
  // By design (keepTenantColumn): a row never changes its tenant.
  ['update-tenant', [TENANT_COLUMN_WRITE]],
  ['model-less-update-tenant', [TENANT_COLUMN_WRITE]],
  // Not tenancy-orm: the ORM aliases folder's self-join $folder$ and $Folder$, one name to SQLite, until
  // v4-orm-sqlite-self-join-alias-case.
  ['join', [/^OrmException: .*ambiguous column name: main\.\$folder\$/]],
]);

function expectAllowed(report: TenantIsolationReport): void {
  const unexpected = [...report.refused].flatMap(([kind, errors]) => errors.filter((error) => !(ALLOWED_REFUSALS.get(kind) ?? []).some((allowed) => allowed.test(error))).map((error) => [kind, error]));
  expect(unexpected, JSON.stringify(unexpected)).to.deep.eq([]);
}

// Not confined until v4-td-03a-to-one-join-tenant (#1940): the joined table of a join, and the target table of a
// many-to-many whereExist(); see "What is not checked" in docs/tenancy-orm/02-tenant-models.md. #1940 puts both back.
const NOT_CONFINED_YET: readonly IsolationOperationKind[] = ['join', 'where-exist'];
const CONFINED_KINDS = ISOLATION_OPERATION_KINDS.filter((kind) => !NOT_CONFINED_YET.includes(kind));

/** Seeds whose join-only run reads a row of the other tenant on this base; v4-td-03a-to-one-join-tenant (#1940) must flip them. */
const JOIN_LEAK_SEEDS: ReadonlyMap<string, number> = new Map([
  ['SQLite', 28366733],
  ['PGlite', -516710174],
]);

const RUNS = Number(process.env.TENANT_ISOLATION_RUNS ?? 100);
const SEED = process.env.TENANT_ISOLATION_SEED === undefined ? {} : { seed: Number(process.env.TENANT_ISOLATION_SEED) };

const BOOTS: ReadonlyArray<readonly [string, () => Promise<Booted | undefined>]> = [
  ['SQLite', bootSqlite],
  ['PGlite', bootPglite],
  ['PostgreSQL', bootPostgres],
  ['MySQL', bootMysql],
];

for (const [name, boot] of BOOTS) {
  describe(`tenantIsolation() over tenancy-orm on ${name}`, function () {
    this.timeout(600_000);
    let app: Booted | undefined;

    before(async function () {
      app = await boot();
      if (app === undefined) this.skip();
    });

    after(async () => {
      await app?.dispose();
    });

    it('no operation in one tenant reads or changes a row of another', async () => {
      if (app === undefined) throw new Error('the suite did not boot');
      const report = await tenantIsolation({ orm: app.orm, tenants: ['t1', 't2'], models: isolationModels(ISOLATION_ORDER), rows: isolationRows, operations: CONFINED_KINDS, numRuns: RUNS, ...SEED });
      expectAllowed(report);
    });

    it('refuses every update of the tenant column, through a model and without one', async () => {
      if (app === undefined) throw new Error('the suite did not boot');
      const report = await tenantIsolation({ orm: app.orm, tenants: ['t1', 't2'], models: isolationModels(ISOLATION_ORDER), rows: isolationRows, operations: ['update-tenant', 'model-less-update-tenant'], numRuns: 10, seed: 1 });
      expectAllowed(report);
      expect([...report.refused.keys()]).to.include.members(['update-tenant', 'model-less-update-tenant']);
    });

    it('no whereExist() in one tenant tells a related row of another apart, Tag left out until #1940', async () => {
      if (app === undefined) throw new Error('the suite did not boot');
      const report = await tenantIsolation({ orm: app.orm, tenants: ['t1', 't2'], models: isolationModels([Invoice, InvoiceLine, InvoiceTag, Folder]), rows: isolationRows, operations: ['where-exist'], numRuns: RUNS, ...SEED });
      expectAllowed(report);
      expect([...report.ran.keys()]).to.deep.eq(['where-exist']);
    });

    const leakSeed = JOIN_LEAK_SEEDS.get(name);
    if (leakSeed !== undefined) {
      it('a join reads a row of another tenant until v4-td-03a-to-one-join-tenant (#1940)', async () => {
        if (app === undefined) throw new Error('the suite did not boot');
        const failure = await tenantIsolation({ orm: app.orm, tenants: ['t1', 't2'], models: isolationModels(ISOLATION_ORDER), rows: isolationRows, operations: ['join'], numRuns: 60, seed: leakSeed }).then(
          () => 'no failure',
          (err: unknown) => (err instanceof Error ? err.message : String(err)),
        );
        expect(failure).to.match(/join in t1 returned rows of t2/);
      });
    }
  });
}

const RLS_BOOTS: ReadonlyArray<readonly [string, () => Promise<RlsApp | undefined>]> = [
  ['PGlite', bootRlsApp],
  ['PostgreSQL', bootPostgresRlsApp],
];

for (const [name, boot] of RLS_BOOTS) {
  describe(`tenantIsolation() under row level security on ${name}`, function () {
    this.timeout(600_000);
    let rls: RlsApp | undefined;

    before(async function () {
      declareRlsModels();
      rls = await boot();
      if (rls === undefined) return this.skip();
      const policies = generateTenantRls(
        tenantRlsTables().filter((t) => t.connection === 'rls'),
        { bypassRole: rls.appRole },
      );
      for (const statement of policies.up) await rls.sql(statement);
    });

    after(async () => {
      await rls?.dispose();
      forgetRlsModels();
    });

    it('no operation, run as the application role, reads or changes a row of another tenant', async () => {
      if (rls === undefined) throw new Error('the suite did not boot');
      const { appRole } = rls;
      const report = await tenantIsolation({
        orm: rls.orm,
        tenants: ['t1', 't2'],
        models: isolationModels([RlsInvoice, RlsMemo]),
        rows: async (tenant, size) => {
          for (let i = 0; i < size; i++) {
            await RlsInvoice.insert({ code: `${tenant}-c${i}` });
            await RlsMemo.insert({ author: `${tenant}-a${i}` });
          }
        },
        within: (run) => actingAs(appRole, run),
        numRuns: RUNS,
        ...SEED,
      });
      expectAllowed(report);
    });
  });
}
