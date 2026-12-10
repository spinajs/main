import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { QueryContext, RuntimeConnectionLimit } from '@spinajs/orm';

import { refreshPlacedColumns } from '@spinajs/tenancy-orm';
import { bootPlacedApp } from './support/pglite.js';
import type { PlacedApp } from './support/pglite.js';
import { PlacedInvoice, SharedUser, declarePlaced, forgetPlaced, provisionSchema } from './support/placed-models.js';
import { inTenant } from './support/scope.js';
import { seedTenant } from './support/tenants.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const pause = (ms: number): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('the cap on tenant connections', function () {
  this.timeout(60_000);
  let placed: PlacedApp;

  const open = (): string[] => [...placed.orm.Connections.keys()].filter((name) => name.includes('@')).sort();
  const touch = async (tenant: string): Promise<void> => {
    await inTenant(tenant, () => SharedUser.where('Id', 1).first());
    await pause(5);
  };

  before(async () => {
    declarePlaced();
    placed = await bootPlacedApp({ orm: { maxOpenPlacements: 2, idleCloseMs: 0 } });
    for (const id of ['t1', 't2', 't3']) {
      await seedTenant({ id, placement: { kind: 'schema', schema: `s_${id}` } });
      await provisionSchema(placed.orm, placed.base, `s_${id}`);
    }
    await refreshPlacedColumns('s_t1');
  });

  after(async () => {
    // the PGlite instance outlives this file when the next one takes it over, and schema mode lists every tenant schema
    for (const id of ['t1', 't2', 't3']) await placed?.base.executeOnDb(`DROP SCHEMA IF EXISTS "s_${id}" CASCADE`, [], QueryContext.Schema);
    await placed?.dispose();
    forgetPlaced();
  });

  it('removes the least recently used idle tenant connection when one more is needed', async () => {
    await touch('t1');
    await touch('t2');
    expect(open()).to.deep.equal(['td5@t1', 'td5@t2']);

    await touch('t3');
    expect(open()).to.deep.equal(['td5@t2', 'td5@t3']);
  });

  it('opens a removed tenant connection again when the tenant comes back', async () => {
    await touch('t1');
    expect(open()).to.deep.equal(['td5@t1', 'td5@t3']);
  });

  it('refuses one more while every tenant connection is in a transaction', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const busy = ['t1', 't3'].map((tenant) => inTenant(tenant, () => PlacedInvoice.transaction(() => gate)));
    await pause(20);

    await expect(inTenant('t2', () => SharedUser.where('Id', 1).first())).to.be.rejectedWith(RuntimeConnectionLimit, 'at most 2');

    release();
    await Promise.all(busy);
  });
});
