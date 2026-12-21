import 'mocha';
import { expect } from 'chai';
import { Injectable } from '@spinajs/di';
import { ModelHook } from '@spinajs/orm';
import type { ModelHookTarget, ModelRowContext } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { bootApp } from './support/app.js';
import { Invoice } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

const seen = { active: false, calls: [] as string[] };

@Injectable(ModelHook, { when: (model: ModelHookTarget) => model === Invoice })
export class InvoiceAfterHooks extends ModelHook {
  public afterUpdate(ctx: ModelRowContext): void {
    if (seen.active) seen.calls.push(`afterUpdate:${String(ctx.instance.PrimaryKeyValue)}`);
  }

  public afterDelete(ctx: ModelRowContext): void {
    if (seen.active) seen.calls.push(`afterDelete:${String(ctx.instance.PrimaryKeyValue)}`);
  }
}

describe('after hooks of a row of another tenant', function () {
  this.timeout(30_000);
  let app: TestApp;

  before(async () => {
    app = await bootApp();
  });

  after(async () => {
    seen.active = false;
    await app?.dispose();
  });

  beforeEach(async () => {
    seen.active = false;
    seen.calls.length = 0;
    await everywhere(() => Invoice.destroy().where('Id', '>', 0));
  });

  it('do not run for an update or a delete the tenant scope narrowed to no row', async () => {
    await inTenant('t2', () => Invoice.insert({ code: 'B-1', status: 'open' }));
    const [foreign] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
    seen.active = true;
    foreign.status = 'void';

    expect(await inTenant('t1', () => foreign.update())).to.deep.include({ RowsAffected: 0 });
    expect(await inTenant('t1', () => foreign.destroy())).to.deep.include({ RowsAffected: 0 });

    expect(seen.calls).to.deep.eq([]);
  });

  it('run for a row of the tenant', async () => {
    await inTenant('t1', () => Invoice.insert({ code: 'A-1', status: 'open' }));
    const [own] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
    seen.active = true;
    own.status = 'void';

    await inTenant('t1', () => own.update());
    await inTenant('t1', () => own.destroy());

    expect(seen.calls).to.deep.eq([`afterUpdate:${own.Id}`, `afterDelete:${own.Id}`]);
  });
});
