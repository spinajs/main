import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidOperation } from '@spinajs/exceptions';
import { ConnectionState, QueryContext, modelDriver, ormConnection } from '@spinajs/orm';
import { TenantUnavailable } from '@spinajs/tenancy';

import { TenantConnectionRouter, placementName, tenantRouter } from '../src/index.js';
import { tenantPool } from '../src/placements.js';
import { bootPlacedApp, pgliteOf, rowsOn } from './support/pglite.js';
import type { PlacedApp } from './support/pglite.js';
import { PlacedInvoice, SharedUser, declarePlaced, forgetPlaced, provisionSchema } from './support/placed-models.js';
import { everywhere, inTenant } from './support/scope.js';
import { seedTenant } from './support/tenants.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

describe('TenantConnectionRouter', function () {
  this.timeout(60_000);
  let placed: PlacedApp;

  function router(): TenantConnectionRouter {
    const found = tenantRouter();
    if (!found) throw new Error('the Orm did not take TenantConnectionRouter');
    return found;
  }

  before(async () => {
    declarePlaced();
    placed = await bootPlacedApp();
    await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
    await seedTenant({ id: 'bare' });
    // a placement whose schema nobody created
    await seedTenant({ id: 'lost', placement: { kind: 'schema', schema: 't_lost' } });
    await provisionSchema(placed.orm, placed.base, 't_acme');
    await new SharedUser({ Id: 1, Name: 'ann' }).insert();
  });

  after(async () => {
    await placed?.dispose();
    forgetPlaced();
  });

  it('is the connection router of the Orm and names placements <base>@<tenant>', () => {
    expect(placed.orm.Router).to.be.instanceOf(TenantConnectionRouter);
    expect(placementName('default', 'acme')).to.equal('default@acme');
    expect([...router().placedBases(placed.orm)]).to.deep.equal(['td5']);
  });

  it('keeps a placed model out of the boot table read, and no other', () => {
    expect(router().hasOwnTable(PlacedInvoice)).to.equal(false);
    expect(router().hasOwnTable(SharedUser)).to.equal(true);
  });

  it('leaves a lookup alone with no scope and in the all-tenants scope', async () => {
    expect(ormConnection('td5')).to.equal(placed.base);
    await everywhere(() => Promise.resolve(expect(modelDriver(SharedUser)).to.equal(placed.base)));
  });

  it('sends every lookup of the base inside a tenant to the tenant connection, registered closed', async () => {
    await inTenant('acme', () => {
      const driver = ormConnection('td5');

      expect(driver.Options.Name).to.equal('td5@acme');
      expect(driver).to.equal(placed.orm.Connections.get('td5@acme'));
      expect(modelDriver(SharedUser)).to.equal(driver);
      expect(modelDriver(PlacedInvoice)).to.equal(driver);
      expect(ormConnection('tenancy')).to.equal(driver);
      expect(router().placementOf(driver)).to.deep.equal({ base: 'td5', tenant: 'acme' });
      expect(router().baseOf(driver)).to.equal(placed.base);
      expect(driver.Options.Pool).to.include({ Min: 0, Max: 2, IdleTimeout: 10000 });
      return Promise.resolve();
    });
    expect(router().placementOf(placed.base)).to.equal(undefined);
    expect(router().baseOf(placed.base)).to.equal(placed.base);
  });

  it('opens the tenant connection on the tenant schema, with the shared schema behind it', async () => {
    await inTenant('acme', async () => {
      const driver = pgliteOf(placed.orm, 'td5@acme');

      expect(await rowsOn(driver, 'SELECT current_schema() AS s')).to.deep.equal([{ s: 't_acme' }]);
      expect(await rowsOn(driver, 'SELECT "Name" FROM td5_users')).to.deep.equal([{ Name: 'ann' }]);
      expect(await rowsOn(driver, 'SELECT count(*)::int AS n FROM td5_invoices')).to.deep.equal([{ n: 0 }]);
      expect(driver.State).to.equal(ConnectionState.Connected);
    });
  });

  it('routes nothing while it runs a function on the base', async () => {
    await inTenant('acme', () => Promise.resolve(expect(router().onBase(() => ormConnection('td5'))).to.equal(placed.base)));
  });

  it('refuses a lookup inside a tenant while a transaction is open on the base connection', async () => {
    // the lookup throws before any statement, so the single PGlite session is not waited for
    const apart = placed.base.transaction(() => inTenant('acme', () => Promise.resolve(ormConnection('td5'))));

    await expect(apart).to.be.rejectedWith(InvalidOperation, 'they would commit apart');
  });

  it('fails closed for a tenant the registry does not know, and for one without a placement', async () => {
    await expect(inTenant('ghost', () => SharedUser.where('Id', 1).first())).to.be.rejectedWith(TenantUnavailable, 'no tenant "ghost"');
    await expect(inTenant('bare', () => SharedUser.where('Id', 1).first())).to.be.rejectedWith(InvalidOperation, 'tenant "bare" has no placement');
  });

  it('fails closed for a tenant whose schema does not exist', async () => {
    // without the check the search path "t_lost", "public" finds td5_users in the shared schema and the read succeeds
    await expect(inTenant('lost', () => SharedUser.where('Id', 1).first())).to.be.rejectedWith(InvalidOperation, 'the schema "t_lost" of tenant "lost" does not exist');
  });

  it('fails closed for a tenant whose schema is a shared schema of the base', async () => {
    const [{ s: shared }] = (await rowsOn(pgliteOf(placed.orm, 'td5'), 'SELECT current_schema() AS s')) as Array<{ s: string }>;
    await seedTenant({ id: 'flat', placement: { kind: 'schema', schema: shared } });

    await expect(inTenant('flat', () => SharedUser.where('Id', 1).first())).to.be.rejectedWith(InvalidOperation, `the schema "${shared}" of tenant "flat" is a shared schema of connection td5`);
  });

  it('fails closed for a tenant whose schema lacks a schema-mode table', async () => {
    await placed.base.executeOnDb('DROP SCHEMA IF EXISTS "t_partial" CASCADE', [], QueryContext.Schema);
    await placed.base.executeOnDb('CREATE SCHEMA "t_partial"', [], QueryContext.Schema);
    await placed.base.executeOnDb('CREATE TABLE "t_partial".td5_invoices ("Id" int PRIMARY KEY, "Total" int, user_id int)', [], QueryContext.Schema);
    await seedTenant({ id: 'partial', placement: { kind: 'schema', schema: 't_partial' } });
    // the columns are known from another tenant, so the open of t_partial reads none
    await inTenant('acme', () => SharedUser.where('Id', 1).first());

    try {
      await expect(inTenant('partial', () => SharedUser.where('Id', 1).first())).to.be.rejectedWith(InvalidOperation, 'td5_lines of schema-mode model PlacedLine is missing in schema t_partial');
    } finally {
      // the PGlite instance is shared by the files of one process: a later one lists td5_invoices in every schema
      await placed.base.executeOnDb('DROP SCHEMA "t_partial" CASCADE', [], QueryContext.Schema);
    }
  });

  it('lays tenancy.orm.pool over the pool of the base connection (SM-10, SM-12)', () => {
    expect(tenantPool({ Min: 3, Max: 20, AcquireTimeout: 5000 }, undefined)).to.deep.equal({ Min: 0, Max: 2, IdleTimeout: 10000, AcquireTimeout: 5000 });
    expect(tenantPool(undefined, { Max: 4, IdleTimeout: 0 })).to.deep.equal({ Min: 0, Max: 4, IdleTimeout: 0, AcquireTimeout: undefined });
  });

  it('forgets a tenant connection the Orm no longer has when it registers the next one', async () => {
    const acme = await inTenant('acme', () => Promise.resolve(ormConnection('td5')));
    await placed.orm.removeConnection('td5@acme');
    await seedTenant({ id: 'later', placement: { kind: 'schema', schema: 't_later' } });

    await inTenant('later', () => Promise.resolve(ormConnection('td5')));

    expect(router().placementOf(acme)).to.equal(undefined);
  });
});
