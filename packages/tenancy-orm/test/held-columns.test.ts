import 'mocha';
import { expect } from 'chai';
import { Injectable } from '@spinajs/di';
import { ModelHook } from '@spinajs/orm';
import type { ModelHookTarget, ModelRowContext } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { bootApp } from './support/app.js';
import { Invoice } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

const store = { active: false, saved: [] as string[] };

/** Keeps the status of an invoice outside its row, only while this suite runs. */
@Injectable(ModelHook, { when: (model: ModelHookTarget) => model === Invoice })
export class StatusElsewhere extends ModelHook {
  public heldColumns(): readonly string[] {
    return store.active ? ['status'] : [];
  }

  public afterUpdate(ctx: ModelRowContext): void {
    if (store.active && ctx.instance instanceof Invoice) store.saved.push(`${ctx.instance.Id}:${ctx.instance.status}`);
  }
}

describe('a column a model hook stores itself, in row mode', function () {
  this.timeout(30_000);

  let app: TestApp;
  let own: Invoice;
  let foreign: Invoice;

  before(async () => {
    app = await bootApp();
  });

  after(async () => {
    store.active = false;
    await app?.dispose();
  });

  beforeEach(async () => {
    store.active = false;
    store.saved.length = 0;
    await everywhere(() => Invoice.destroy().where('Id', '>', 0));
    await inTenant('t1', () => Invoice.insert({ code: 'A-1', status: 'open' }));
    await inTenant('t2', () => Invoice.insert({ code: 'B-1', status: 'open' }));
    [own] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
    [foreign] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
    store.active = true;
  });

  it('is not stored for the id of a row of another tenant', async () => {
    const named = new Invoice({ Id: foreign.Id, tenant_id: 't1', code: 'X-1', status: 'void' });

    expect(await inTenant('t1', () => named.update())).to.deep.include({ RowsAffected: 0 });

    expect(store.saved).to.deep.eq([]);
    const [row] = await everywhere(() => Invoice.where('Id', foreign.Id));
    expect([row.code, row.status, row.tenant_id]).to.deep.eq(['B-1', 'open', 't2']);
  });

  for (const mixed of [false, true]) {
    const change = mixed ? 'next to a plain change' : 'alone';
    const edit = (row: Invoice): Invoice => {
      row.status = 'void';
      if (mixed) row.code = 'X-1';
      return row;
    };

    it(`is stored for a row of the tenant, ${change}`, async () => {
      expect(await inTenant('t1', () => edit(own).update())).to.deep.include({ RowsAffected: 1 });
      own.status = 'paid';
      expect((await inTenant('t1', () => own.save())).Updated).to.eq(1);

      expect(store.saved).to.deep.eq([`${own.Id}:void`, `${own.Id}:paid`]);
    });

    it(`is not stored for a loaded row of another tenant, ${change}`, async () => {
      expect(await inTenant('t1', () => edit(foreign).update())).to.deep.include({ RowsAffected: 0 });
      foreign.status = 'paid';
      expect((await inTenant('t1', () => foreign.save())).Updated).to.eq(0);

      expect(store.saved).to.deep.eq([]);
    });
  }
});
