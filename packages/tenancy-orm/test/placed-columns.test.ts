import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { QueryContext, extractModelDescriptor } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { PgliteOrmDriver } from '@spinajs/orm-pglite';
import { PostgresCatalogReader } from '@spinajs/orm-postgres';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { placedModels, refreshPlacedColumns, tenantRouter, warmPlacedColumns } from '../src/index.js';
import { bootPlacedApp, rowsOn } from './support/pglite.js';
import type { PlacedApp } from './support/pglite.js';
import { PlacedInvoice, PlacedLine, declarePlaced, forgetPlaced, provisionSchema } from './support/placed-models.js';
import { inTenant } from './support/scope.js';
import { TestTenantModels } from './support/tenant-models.js';
import { seedTenant } from './support/tenants.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const columns = (): string[] => extractModelDescriptor(PlacedInvoice)?.Columns.map((c) => c.Name) ?? [];

function known(placed: PlacedApp): boolean {
  return tenantRouter()?.columnsKnown(placed.orm) === true;
}

describe('columns of a schema-mode model', function () {
  this.timeout(60_000);
  let placed: PlacedApp;

  before(async () => {
    placed = await bootPlacedApp();
    await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
    await provisionSchema(placed.orm, placed.base, 't_acme', 'acme');
  });

  after(async () => {
    await placed?.dispose();
    forgetPlaced();
  });

  it('are not read at boot: the table is in no shared schema', () => {
    expect(placedModels(placed.orm)).to.have.members([PlacedInvoice, PlacedLine]);
    expect(columns()).to.not.include('Total');
    expect(known(placed)).to.equal(false);
  });

  it('refuses a write built before they were known, once, and reads them', async () => {
    const first = inTenant('acme', () => new PlacedInvoice({ Id: 1, Total: 5, user_id: 1 }).insert());
    await expect(first).to.be.rejectedWith(InvalidOperation, 'run the statement again');

    expect(known(placed)).to.equal(true);
    expect(columns()).to.include('Total');

    await inTenant('acme', () => new PlacedInvoice({ Id: 1, Total: 5, user_id: 1 }).insert());
    expect(await rowsOn(placed.base, 'SELECT "Total" FROM "t_acme".td5_invoices')).to.deep.equal([{ Total: 5 }]);
  });

  it('reads them again after a migration of the tenant schema', async () => {
    await placed.base.executeOnDb('ALTER TABLE "t_acme".td5_invoices ADD COLUMN "Note" varchar(16)', [], QueryContext.Schema);
    expect(columns()).to.not.include('Note');

    await refreshPlacedColumns('t_acme');
    expect(columns()).to.include('Note');
  });

  it('keeps writes running while they are read again', async () => {
    const refresh = refreshPlacedColumns('t_acme');
    await inTenant('acme', () => new PlacedInvoice({ Id: 2, Total: 6, user_id: 1 }).insert());
    await refresh;
  });

  it('fails the read when the placed table also exists in the shared schema', async () => {
    await placed.base.schema().createTable('td5_invoices', (t) => {
      t.int('Id').primaryKey();
    });
    try {
      await expect(refreshPlacedColumns('t_acme')).to.be.rejectedWith(InvalidOperation, 'PerPlacement: true');
    } finally {
      await placed.base.executeOnDb('DROP TABLE td5_invoices', [], QueryContext.Schema);
    }
    await refreshPlacedColumns('t_acme');
  });

  it('fails the read from a schema that has no table of the model, and keeps the columns it had', async () => {
    await placed.base.executeOnDb('CREATE SCHEMA IF NOT EXISTS "t_empty"', [], QueryContext.Schema);

    await expect(refreshPlacedColumns('t_empty')).to.be.rejectedWith(InvalidOperation, 'is missing in schema t_empty');
    expect(columns()).to.include('Total');
    expect(known(placed)).to.equal(true);
    await refreshPlacedColumns('t_acme');
  });

  it('opens a tenant connection while a refresh runs, without waiting for it', async () => {
    await seedTenant({ id: 'globex', placement: { kind: 'schema', schema: 't_globex' } });
    await provisionSchema(placed.orm, placed.base, 't_globex', 'globex');
    await refreshPlacedColumns('t_acme');

    // The refresh reads no column until the open finished: an open that waited for it would time out here.
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const read = sinon.stub(PostgresCatalogReader.prototype, 'tableInfo').callsFake(async function (this: PostgresCatalogReader, name: string, schema?: string) {
      await gate;
      return read.wrappedMethod.call(this, name, schema);
    });
    try {
      let refreshed = false;
      const refresh = (async () => {
        await refreshPlacedColumns('t_acme');
        refreshed = true;
      })();
      await inTenant('globex', () => PlacedInvoice.where('Id', '>', 0));
      expect(refreshed).to.equal(false);
      release();
      await refresh;
    } finally {
      read.restore();
      release();
    }
  });
});

describe('columns of a schema-mode model, on a base connection with two shared schemas', function () {
  this.timeout(60_000);
  let placed: PlacedApp;

  before(async () => {
    placed = await bootPlacedApp({}, {}, {}, ['td5_shared_b']);
    await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
    await provisionSchema(placed.orm, placed.base, 't_acme', 'acme');
  });

  after(async () => {
    await placed?.dispose();
    forgetPlaced();
  });

  it('fails the read when the placed table exists in the second shared schema only', async () => {
    await placed.base.executeOnDb('CREATE TABLE "td5_shared_b".td5_invoices ("Id" int PRIMARY KEY)', [], QueryContext.Schema);
    try {
      await expect(refreshPlacedColumns('t_acme')).to.be.rejectedWith(InvalidOperation, 'exists in the shared schema of connection td5');
    } finally {
      await placed.base.executeOnDb('DROP TABLE "td5_shared_b".td5_invoices', [], QueryContext.Schema);
    }
    await refreshPlacedColumns('t_acme');
  });
});

describe('columns of a schema-mode model, when the process starts', function () {
  this.timeout(60_000);
  let placed: PlacedApp;

  before(async () => {
    placed = await bootPlacedApp();
    await seedTenant({ id: 'idle', state: 'suspended', placement: { kind: 'schema', schema: 't_idle' } });
    await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
    await provisionSchema(placed.orm, placed.base, 't_acme', 'acme');
  });

  after(async () => {
    await placed?.dispose();
    forgetPlaced();
  });

  it('are read from the first active tenant that has a placement, and a select then runs at once', async () => {
    expect(known(placed)).to.equal(false);
    await warmPlacedColumns(placed.orm);

    expect(known(placed)).to.equal(true);
    expect(columns()).to.include('Total');
    expect(await inTenant('acme', () => PlacedInvoice.where('Id', '>', 0))).to.deep.equal([]);
  });
});

describe('columns of a schema-mode model on a PGlite connection without Options.Shared', function () {
  this.timeout(60_000);
  let app: TestApp | undefined;

  before(async () => {
    app = await createTestApp({
      config: {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: {
          DefaultConnection: 'sqlite',
          StrictTableCheck: false,
          Connections: [
            { Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' },
            { Driver: 'orm-driver-pglite', Filename: ':memory:', Name: 'td5' },
          ],
          Aliases: { tenancy: 'sqlite' },
        },
      },
      register: (c) => {
        c.register(PgliteOrmDriver).as('orm-driver-pglite');
        declarePlaced(c.resolve(TestTenantModels));
      },
    });
    await migrateTestDatabase(app.container);
  });

  after(async () => {
    await app?.dispose();
    forgetPlaced();
  });

  it('refuses the read before it touches a schema, quoting the driver (TEN006)', async () => {
    const read = refreshPlacedColumns('t_acme');

    await expect(read).to.be.rejectedWith(
      NotSupported,
      'tenancy-orm: connection td5, which uses orm-driver-pglite, cannot serve schema isolation: driver PgliteOrmDriver cannot set the schemas of connection td5: it names no Options.Shared, and a PGlite instance of its own cannot be opened a second time (TEN006)',
    );
  });
});
