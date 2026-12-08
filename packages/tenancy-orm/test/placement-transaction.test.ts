import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { ormConnection } from '@spinajs/orm';
import { TenantSwitchDenied, runAcrossTenants } from '@spinajs/tenancy';

import { carriesTenantSettings, registerTenantModel } from '../src/index.js';
import { unregisterTenantModel } from '../src/registry.js';
import { bootPlacedApp } from './support/pglite.js';
import type { PlacedApp } from './support/pglite.js';
import { PlacedInvoice, SharedUser, declarePlaced, forgetPlaced, provisionSchema } from './support/placed-models.js';
import { inTenant } from './support/scope.js';
import { seedTenant } from './support/tenants.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

describe('transactions on a tenant connection', function () {
  this.timeout(60_000);
  let placed: PlacedApp;

  before(async () => {
    declarePlaced();
    placed = await bootPlacedApp();
    await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
    await provisionSchema(placed.orm, placed.base, 't_acme');
    await placed.orm.reloadTableInfo({ models: [PlacedInvoice], schema: 't_acme' });
  });

  after(async () => {
    await placed?.dispose();
    forgetPlaced();
  });

  it('refuses a change of scope while a transaction is open on it', async () => {
    const leaving = inTenant('acme', () => PlacedInvoice.transaction(() => runAcrossTenants('nightly report', () => Promise.resolve())));

    await expect(leaving).to.be.rejectedWith(TenantSwitchDenied, 'inside an open transaction on the tenant connection td5@acme');
  });

  it('allows the change once the transaction has ended', async () => {
    await inTenant('acme', async () => {
      await PlacedInvoice.transaction(() => Promise.resolve());
    });
    await runAcrossTenants('nightly report', () => Promise.resolve());
  });

  it('carries the tenant settings of its base connection', async () => {
    // a row-mode model with row level security on the base connection, for this test only
    registerTenantModel(SharedUser, { isolation: 'row', column: 'Name', rls: true });
    try {
      expect(carriesTenantSettings(placed.base)).to.equal(true);
      await inTenant('acme', () => Promise.resolve(expect(carriesTenantSettings(ormConnection('td5'))).to.equal(true)));
    } finally {
      unregisterTenantModel(SharedUser);
    }
  });
});
