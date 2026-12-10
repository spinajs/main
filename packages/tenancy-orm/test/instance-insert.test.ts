import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { ModelBase, ModelHook } from '@spinajs/orm';
import type { ModelHookTarget, ModelRowContext } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantMismatch, TenantRequired } from '@spinajs/tenancy';
import { TenantInsertHook, TenantModels } from '../src/index.js';
import { bootApp } from './support/app.js';
import { ArchivedInvoice, ArchivedNote, Carrier, Depot, Invoice, InvoiceLine, InvoiceTag, Ledger, Note, Orphan, Tag, TenantOwned } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';
import { TestTenantModels } from './support/tenant-models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/**
 * Runs `fn` with Invoice and the models of its relations declared on the connection's own name: save() refuses a model
 * declared on an alias of its connection ("save() cannot span connections"), a defect of the ORM outside this suite.
 */
async function onOwnConnectionName<T>(fn: () => Promise<T>): Promise<T> {
  const declared = [Invoice, InvoiceLine, InvoiceTag, Tag].map((model) => ({ descriptor: model.getModelDescriptor(), connection: model.getModelDescriptor().Connection }));
  for (const { descriptor } of declared) descriptor.Connection = 'sqlite';
  try {
    return await fn();
  } finally {
    for (const { descriptor, connection } of declared) descriptor.Connection = connection;
  }
}

const stored = async (): Promise<string[]> => (await everywhere(() => Invoice.query())).map((row) => `${row.code}:${row.tenant_id}`).sort();

describe('TenantInsertHook, model instances', function () {
  this.timeout(30_000);

  let app: TestApp;

  before(async () => {
    app = await bootApp();
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await everywhere(async () => {
      await Invoice.destroy().where('Id', '>', 0);
      await Note.destroy().where('Id', '>', 0);
      // Another tenant's row: an unconfined read or a write that ignores the scope would reach it.
      await Invoice.insert({ code: 'B-0', status: 'open', tenant_id: 't2' });
    });
    await Carrier.destroy().where('Id', '>', 0);
  });

  it('sets the tenant on instances that create(), insert() and Model.insert() write, and leaves them clean', async () => {
    const created = await inTenant('t1', () => Invoice.create({ code: 'A-1', status: 'open' }));
    const inserted = new Invoice({ code: 'A-2', status: 'open' });
    await inTenant('t1', () => inserted.insert());
    const listed = [new Invoice({ code: 'A-3', status: 'open' }), new Invoice({ code: 'A-4', status: 'open' })];
    await inTenant('t1', () => Invoice.insert(listed));

    expect([created, inserted, ...listed].map((row) => row.tenant_id)).to.deep.eq(['t1', 't1', 't1', 't1']);
    expect(created.IsDirty).to.eq(false);
    expect(await stored()).to.deep.eq(['A-1:t1', 'A-2:t1', 'A-3:t1', 'A-4:t1', 'B-0:t2']);
    expect((await inTenant('t2', () => Invoice.query())).map((row) => row.code)).to.deep.eq(['B-0']);
  });

  it('sets the tenant through getOrCreate() and save()', async () => {
    // getOrCreate(null, ...) takes the newest row it can read: unconfined, that is the other tenant's B-0.
    const made = await inTenant('t3', () => Invoice.getOrCreate(null, { code: 'C-1', status: 'open' }));
    const saved = new Invoice({ code: 'C-2', status: 'open' });
    await onOwnConnectionName(() => inTenant('t3', () => saved.save()));

    expect([made.tenant_id, saved.tenant_id]).to.deep.eq(['t3', 't3']);
    expect(await stored()).to.deep.eq(['B-0:t2', 'C-1:t3', 'C-2:t3']);
  });

  it('keeps TenantMismatch for an instance that carries another tenant, and writes nothing', async () => {
    await expect(inTenant('t1', () => new Invoice({ code: 'A-9', status: 'open', tenant_id: 't2' }).insert())).to.be.rejectedWith(TenantMismatch, 'tenancy-orm: insert into invoice carries tenant_id "t2" inside tenant "t1"');
    expect(await stored()).to.deep.eq(['B-0:t2']);
  });

  it('throws TenantRequired without a scope, not a NOT NULL error', async () => {
    await expect(new Invoice({ code: 'X', status: 'open' }).insert()).to.be.rejectedWith(TenantRequired, 'tenancy-orm: insert on tenant table invoice of Invoice needs a tenant scope: run it inside runInTenant(), or leave the scope with a declared reason');
  });

  it('keeps TenantRequired in the all-tenants scope, where the instance names its tenant', async () => {
    await expect(everywhere(() => new Invoice({ code: 'X', status: 'open' }).insert())).to.be.rejectedWith(TenantRequired, 'tenancy-orm: insert into invoice in the all-tenants scope must set tenant_id on every row');

    await everywhere(() => new Invoice({ code: 'C-9', status: 'open', tenant_id: 't3' }).insert());
    expect(await stored()).to.deep.eq(['B-0:t2', 'C-9:t3']);
  });

  it('runs ahead of application hooks, which see the tenant column set', async () => {
    const seen: unknown[] = [];
    class SeesTenant extends ModelHook {
      public appliesTo(model: Class<ModelBase>): boolean {
        return model === Invoice;
      }

      public beforeInsert(ctx: ModelRowContext): void {
        seen.push(Reflect.get(ctx.instance, 'tenant_id'));
      }
    }
    DI.register(SeesTenant).as(ModelHook);
    try {
      await inTenant('t1', () => new Invoice({ code: 'A-1', status: 'open' }).insert());
    } finally {
      DI.unregister(SeesTenant);
    }

    expect(seen).to.deep.eq(['t1']);
  });

  it("uses the column the model's @Tenant names", async () => {
    const note = await inTenant('t1', () => Note.create({ body: 'mine' }));

    expect(note.org).to.eq('t1');
  });

  it('leaves a tenant model without the column to the middleware, and a shared model alone', async () => {
    await expect(inTenant('t1', () => new Orphan({ label: 'x' }).insert())).to.be.rejectedWith(InvalidOperation, 'tenancy-orm: table orphan of tenant model Orphan has no column tenant_id');

    const carrier = await Carrier.create({ name: 'dhl' });
    expect(carrier.Id).to.be.a('number');
  });

  describe('registration', () => {
    class LateTenant extends ModelBase<LateTenant> {}

    const listed = (model: ModelHookTarget): boolean => DI.resolve(Array.ofType(ModelHook).for<ModelHookTarget>(model)).some((hook) => hook instanceof TenantInsertHook);

    afterEach(() => {
      DI.resolve(TestTenantModels).forget(LateTenant);
    });

    it('is not listed for a model that is not a tenant model', () => {
      expect([Carrier, Depot].map(listed)).to.deep.eq([false, false]);
    });

    it('is listed for a tenant model and for a subclass of one', () => {
      expect([Invoice, Note, ArchivedNote, Ledger].map(listed)).to.deep.eq([true, true, true, true]);
    });

    it('is listed for a model declared after the first write', async () => {
      await inTenant('t1', () => Invoice.create({ code: 'A-1', status: 'open' }));
      expect(listed(LateTenant)).to.eq(false);

      DI.resolve(TestTenantModels).declare(LateTenant, {});

      expect(listed(LateTenant)).to.eq(true);
    });

    it('reads the declarations only: the same models as TenantModels.of(), without its configuration checks', () => {
      const tenantModels = DI.resolve(TenantModels);
      const models = [Carrier, Depot, Invoice, InvoiceLine, Note, ArchivedNote, ArchivedInvoice, TenantOwned, Ledger, Orphan, LateTenant];
      expect(models.map((model) => tenantModels.has(model))).to.deep.eq(models.map((model) => tenantModels.of(model) !== undefined));

      DI.resolve(TestTenantModels).declare(LateTenant, { column: false });

      expect(() => tenantModels.of(LateTenant)).to.throw(InvalidArgument, 'row isolation needs a tenant column');
      expect(listed(LateTenant)).to.eq(true);
    });

    it('limits a subclass registered without when to tenant models', async () => {
      const inserted: string[] = [];
      class Sub extends TenantInsertHook {
        public beforeInsert(ctx: ModelRowContext): void {
          inserted.push(ctx.model.name);
        }
      }
      DI.register(Sub).as(ModelHook);
      try {
        const listedSub = (model: ModelHookTarget): boolean => DI.resolve(Array.ofType(ModelHook).for<ModelHookTarget>(model)).some((hook) => hook instanceof Sub);
        expect([Carrier, Invoice].map(listedSub)).to.deep.eq([true, true]);

        await Carrier.create({ name: 'dhl' });
        await inTenant('t1', () => Invoice.create({ code: 'A-1', status: 'open' }));
      } finally {
        DI.unregister(Sub);
      }

      expect(inserted).to.deep.eq(['Invoice']);
    });
  });
});
