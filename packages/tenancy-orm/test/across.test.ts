import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { InvalidArgument, InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { DI } from '@spinajs/di';
import { DataException, InsertBehaviour, InsertQueryBuilder, Orm, OrmException, QueryMiddleware } from '@spinajs/orm';
import type { OrmDriver, QueryBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantMismatch, TenantRequired, TenantSwitchDenied, runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { bootApp } from './support/app.js';
import { Badge, Carrier, Depot, Folder, Invoice, InvoiceLine, InvoiceTag, InvoiceView, Orphan, Tag, TenantOwned } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';
import { TestTenantModels } from './support/tenant-models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const codes = (rows: readonly Invoice[]): string[] => rows.map((row) => row.code).sort();

/** Runs `armed` once, after the tenancy middleware (80) and before the next upsert is sent: a concurrent writer. */
class BetweenReadAndUpsert extends QueryMiddleware {
  public order = 85;
  public armed: ((query: InsertQueryBuilder) => Promise<void>) | undefined;

  afterQueryCreation(): void {}

  beforeQueryExecution(query: QueryBuilder): Promise<void> | undefined {
    const armed = this.armed;
    if (!(query instanceof InsertQueryBuilder) || !query.Update || armed === undefined) return undefined;
    this.armed = undefined;
    return armed(query);
  }
}

// At load, before the ORM boots.
DI.register(BetweenReadAndUpsert).as(QueryMiddleware);

describe('.acrossTenants()', function () {
  this.timeout(30_000);

  let app: TestApp;
  let driver: OrmDriver;

  before(async () => {
    app = await bootApp();
    const connection = (await app.resolve(Orm)).Connections.get('default');
    if (!connection) throw new Error('no default connection');
    driver = connection;
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await everywhere(async () => {
      await Invoice.destroy().where('Id', '>', 0);
      await InvoiceLine.destroy().where('Id', '>', 0);
      await InvoiceTag.destroy().where('Id', '>', 0);
      await Tag.destroy().where('Id', '>', 0);
    });
    await inTenant('t1', () => Invoice.insert({ code: 'A-1', status: 'open' }));
    await inTenant('t2', () => Invoice.insert({ code: 'B-1', status: 'open' }));
  });

  it('reads the rows of every tenant, from inside a tenant and with no scope', async () => {
    expect(codes(await inTenant('t1', () => Invoice.query().acrossTenants('nightly dunning report')))).to.deep.eq(['A-1', 'B-1']);
    expect(codes(await Invoice.where('status', 'open').acrossTenants('nightly dunning report'))).to.deep.eq(['A-1', 'B-1']);
  });

  it('keeps the reason on the builder, on a clone and on the pages of a stream', async () => {
    const query = Invoice.query().orderBy('Id').acrossTenants('export');
    expect(query.Context.tenancy).to.deep.eq({ across: 'export' });
    expect(codes(await inTenant('t1', () => query.clone()))).to.deep.eq(['A-1', 'B-1']);

    const streamed: string[] = [];
    for await (const row of Invoice.query().orderBy('Id').acrossTenants('export').stream({ batchSize: 1 })) streamed.push(row.code);
    expect(streamed).to.deep.eq(['A-1', 'B-1']);
  });

  it('keeps the reason on the probe that judges a refused keyset cursor', async () => {
    const first = await inTenant('t1', () => Invoice.query().acrossTenants('export').paginate({ orderBy: [['Id', 'asc']], limit: 1 }));
    if (first.next === null) throw new Error('the first page has a next cursor');
    const after = first.next;
    const execute = sinon.stub(driver, 'execute').callThrough();
    execute.onFirstCall().rejects(new DataException('conversion failed'));
    try {
      await expect(inTenant('t1', () => Invoice.query().acrossTenants('export').paginate({ orderBy: [['Id', 'asc']], limit: 1, after }))).to.be.rejectedWith(DataException);
    } finally {
      execute.restore();
    }

    expect(execute.callCount).to.eq(2);
    expect(execute.secondCall.args[0].Context.tenancy).to.deep.eq({ across: 'export' });
  });

  it('keeps the reason as a plain member of the context: nothing hidden is left on the builder', () => {
    const query = Invoice.query().acrossTenants('export');

    expect(Object.keys(query.Context)).to.include('tenancy');
    expect(Object.getOwnPropertySymbols(query).map((s) => s.description)).to.not.include('@spinajs/tenancy-orm:across');
  });

  it('confines every page of a stream that has no escape, also inside a transaction', async () => {
    await inTenant('t1', () => Invoice.insert({ code: 'A-2', status: 'open' }));
    const read = async (): Promise<string[]> => {
      const streamed: string[] = [];
      for await (const row of Invoice.query().orderBy('Id').stream({ batchSize: 1 })) streamed.push(row.code);
      return streamed;
    };
    expect(await runInTenant('t1', read)).to.deep.eq(['A-1', 'A-2']);
    expect(await runInTenant('t1', () => driver.transaction(read))).to.deep.eq(['A-1', 'A-2']);
  });

  it('updates and deletes across tenants when the statement says so', async () => {
    await inTenant('t1', () => Invoice.update({ status: 'void' }).where('status', 'open').acrossTenants('migration 42'));
    expect((await everywhere(() => Invoice.query())).map((row) => row.status)).to.deep.eq(['void', 'void']);

    await Invoice.destroy().where('status', 'void').acrossTenants('migration 42');
    expect(await everywhere(() => Invoice.query())).to.have.length(0);
  });

  it('widens that one statement only: not a clone made before, not the next query, not a populated relation', async () => {
    const [a1] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
    const [b1] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
    await inTenant('t1', () => InvoiceLine.insert({ invoice_id: a1.Id, sku: 'own' }));
    await inTenant('t2', () => InvoiceLine.insert({ invoice_id: b1.Id, sku: 'theirs' }));

    const query = Invoice.query();
    const earlier = query.clone();
    query.acrossTenants('report');
    expect(earlier.Context.tenancy).to.eq(undefined);
    expect(codes(await inTenant('t1', () => earlier))).to.deep.eq(['A-1']);
    expect(codes(await inTenant('t1', () => Invoice.query()))).to.deep.eq(['A-1']);

    const loaded = await inTenant('t1', () => Invoice.query().populate('Lines').acrossTenants('report'));
    const lines = Object.fromEntries(loaded.map((row) => [row.code, Array.from(row.Lines, (line) => line.sku)]));
    expect(lines).to.deep.eq({ 'A-1': ['own'], 'B-1': [] });
    await expect(Promise.resolve(Invoice.query().populate('Lines').acrossTenants('report'))).to.be.rejectedWith(TenantRequired, 'select on tenant table invoice_line');
  });

  it('widens the orphan delete of a sync() only when its callback says so', async () => {
    const [a1] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
    await inTenant('t1', () => InvoiceLine.insert({ invoice_id: a1.Id, sku: 'own' }));
    // t2's line on a1 of t1 crosses tenants, which a statement through the middlewares refuses.
    await driver.execute(driver.insert().into('invoice_line').values({ tenant_id: 't2', invoice_id: a1.Id, sku: 'theirs' }));
    const [b1] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
    await inTenant('t2', () => InvoiceLine.insert({ invoice_id: b1.Id, sku: 'other invoice' }));
    const skus = async (): Promise<string[]> => (await everywhere(() => InvoiceLine.query())).map((line) => line.sku).sort();

    await inTenant('t1', () => a1.Lines.sync());
    expect(await skus()).to.deep.eq(['other invoice', 'theirs']);
    await inTenant('t1', () => a1.Lines.sync(function () {}));
    expect(await skus()).to.deep.eq(['other invoice', 'theirs']);

    await inTenant('t1', () =>
      a1.Lines.sync(function () {
        this.acrossTenants('invoice merge');
      }),
    );
    expect(await skus()).to.deep.eq(['other invoice']);
  });

  describe('in the sync() of a many-to-many list', () => {
    let a1: Invoice;
    let kept: Tag;

    // A-1 links `kept` and `dropped` in t1 and in t2; B-1 links `dropped` in t2.
    beforeEach(async () => {
      [a1] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
      const [b1] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
      await inTenant('t1', async () => {
        await Tag.insert({ name: 'kept' });
        await Tag.insert({ name: 'dropped' });
      });
      const [dropped, keptTag] = await inTenant('t1', () => Tag.query().orderBy('name'));
      kept = keptTag;
      for (const [tenant, invoice, tag] of [
        ['t1', a1, kept],
        ['t1', a1, dropped],
        ['t2', a1, kept],
        ['t2', a1, dropped],
        ['t2', b1, dropped],
      ] as const) {
        // A link of t2 to a1 or to a tag of t1 crosses tenants, which a statement through the middlewares refuses.
        if (tenant === 't1') await inTenant(tenant, () => InvoiceTag.insert({ invoice_id: invoice.Id, tag_id: tag.Id }));
        else await driver.execute(driver.insert().into('invoice_tag').values({ tenant_id: tenant, invoice_id: invoice.Id, tag_id: tag.Id }));
      }
      a1.Tags.push(kept);
    });

    const links = async (): Promise<string[]> => {
      const names = new Map((await everywhere(() => Tag.query())).map((tag) => [tag.Id, tag.name]));
      const codes = new Map((await everywhere(() => Invoice.query())).map((invoice) => [invoice.Id, invoice.code]));
      const rows = await everywhere(() => InvoiceTag.query());
      return rows.map((row) => `${row.tenant_id} ${codes.get(row.invoice_id)} ${names.get(row.tag_id)}`).sort();
    };
    const everyLink = ['t1 A-1 dropped', 't1 A-1 kept', 't2 A-1 dropped', 't2 A-1 kept', 't2 B-1 dropped'];

    it('confines the junction delete when the callback does not widen it', async () => {
      await inTenant('t1', () => a1.Tags.sync());
      expect(await links()).to.deep.eq(['t1 A-1 kept', 't2 A-1 dropped', 't2 A-1 kept', 't2 B-1 dropped']);
      await inTenant('t1', () => a1.Tags.sync(function () {}));
      expect(await links()).to.deep.eq(['t1 A-1 kept', 't2 A-1 dropped', 't2 A-1 kept', 't2 B-1 dropped']);
    });

    it('widens the junction delete on a connection without tenant settings', async () => {
      const models = DI.resolve(TestTenantModels);
      models.declare(TenantOwned, {});
      try {
        await inTenant('t1', () =>
          a1.Tags.sync(function () {
            this.acrossTenants('invoice merge');
          }),
        );
      } finally {
        models.forget(TenantOwned);
      }
      expect(await links()).to.deep.eq(['t1 A-1 kept', 't2 A-1 kept', 't2 B-1 dropped']);
    });

    // The read of existing links runs first, in the current scope, and the callback cannot reach it.
    it('refuses the widened junction delete after the read of existing links pinned the tenant', async () => {
      const widened = inTenant('t1', () =>
        a1.Tags.sync(function () {
          this.acrossTenants('invoice merge');
        }),
      );
      await expect(widened).to.be.rejectedWith(TenantSwitchDenied, 'the tenant scope changed from tenant:t1 to all');
      expect(await links()).to.deep.eq(everyLink);
    });

    it('needs a tenant scope for the read of existing links', async () => {
      const unscoped = a1.Tags.sync(function () {
        this.acrossTenants('invoice merge');
      });
      await expect(unscoped).to.be.rejectedWith(TenantRequired, 'select on tenant table invoice_tag');
      expect(await links()).to.deep.eq(everyLink);
    });

    it('runs the whole sync() across tenants inside runAcrossTenants()', async () => {
      await runAcrossTenants('invoice merge', () => a1.Tags.sync());
      expect(await links()).to.deep.eq(['t1 A-1 kept', 't2 A-1 kept', 't2 B-1 dropped']);
    });

    describe('a member with no link row', () => {
      let fresh: Tag;

      beforeEach(async () => {
        fresh = await inTenant('t1', async () => {
          await Tag.insert({ name: 'fresh' });
          return (await Tag.where('name', 'fresh'))[0];
        });
      });

      it('gets a link of the current tenant from sync() and from update()', async () => {
        a1.Tags.add(fresh);
        await inTenant('t1', () => a1.Tags.sync());
        expect(await links()).to.deep.eq(['t1 A-1 fresh', 't1 A-1 kept', 't2 A-1 dropped', 't2 A-1 kept', 't2 B-1 dropped']);

        await everywhere(() => InvoiceTag.destroy().where('tag_id', fresh.Id));
        await inTenant('t1', () => a1.Tags.update());
        expect(await links()).to.deep.eq(['t1 A-1 fresh', 't1 A-1 kept', 't2 A-1 dropped', 't2 A-1 kept', 't2 B-1 dropped']);
      });

      // A link of t1 to B-1 of t2 would name another tenant's invoice: the foreign-key check refuses it.
      it('refuses a link in the current tenant to an invoice of another tenant, and leaves the rows', async () => {
        const [b1] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
        b1.Tags.push(...(await inTenant('t1', () => Tag.where('name', 'dropped'))));

        await expect(inTenant('t1', () => b1.Tags.sync())).to.be.rejectedWith(TenantMismatch, `sets invoice_id ${b1.Id}, which names no row of invoice in tenant "t1"`);
        expect(await links()).to.deep.eq(everyLink);
      });

      it('refuses junction data of another tenant inside a tenant and writes nothing', async () => {
        a1.Tags.add(fresh, { tenant_id: 't2' });
        await expect(inTenant('t1', () => a1.Tags.sync())).to.be.rejectedWith(TenantMismatch, 'carries tenant_id "t2" inside tenant "t1"');
        expect(await links()).to.deep.eq(everyLink);
      });

      // A junction model the caller gives is serialised as a model instance, which needs its tenant column set.
      it('refuses junction data without the tenant column inside a tenant and writes nothing', async () => {
        a1.Tags.add(fresh, { note: 'urgent' });
        await expect(inTenant('t1', () => a1.Tags.sync())).to.be.rejectedWith(OrmException, 'Field tenant_id cannot be null');
        expect(await links()).to.deep.eq(everyLink);

        a1.Tags.remove(fresh);
        a1.Tags.add(fresh, { note: 'urgent', tenant_id: 't1' });
        await inTenant('t1', () => a1.Tags.sync());
        expect(await links()).to.deep.eq(['t1 A-1 fresh', 't1 A-1 kept', 't2 A-1 dropped', 't2 A-1 kept', 't2 B-1 dropped']);
        expect((await everywhere(() => InvoiceTag.where('tag_id', fresh.Id))).map((row) => row.note)).to.deep.eq(['urgent']);
      });

      it('needs the tenant column on the junction data inside runAcrossTenants()', async () => {
        a1.Tags.add(fresh);
        await expect(runAcrossTenants('invoice merge', () => a1.Tags.sync())).to.be.rejectedWith(TenantRequired, 'must set tenant_id on every row');
        expect(await links()).to.deep.eq(everyLink);

        // a link row of t2 would name A-1 and a tag of t1: the foreign-key check refuses it in this scope too
        a1.Tags.remove(fresh);
        a1.Tags.add(fresh, { tenant_id: 't2' });
        await expect(runAcrossTenants('invoice merge', () => a1.Tags.sync())).to.be.rejectedWith(TenantMismatch, 'which names no row of invoice in tenant "t2"');
        expect(await links()).to.deep.eq(everyLink);

        a1.Tags.remove(fresh);
        a1.Tags.add(fresh, { tenant_id: 't1' });
        await runAcrossTenants('invoice merge', () => a1.Tags.sync());
        expect(await links()).to.deep.eq(['t1 A-1 fresh', 't1 A-1 kept', 't2 A-1 kept', 't2 B-1 dropped']);
      });
    });
  });

  it('leaves the shape rules of part 2 as they are in the all-tenants scope', async () => {
    // B9: another table on a tenant model passes in the all-tenants scope; a to-one populate is confined, and the recursive refusal comes from the ORM.
    expect(await inTenant('t1', () => Invoice.query().from('carrier').acrossTenants('report'))).to.be.an('array');
    expect(codes(await inTenant('t1', () => Invoice.query().populate('Carrier').acrossTenants('report')))).to.deep.eq(['A-1', 'B-1']);
    expect(codes(await inTenant('t1', () => Invoice.query().populate('Carrier')))).to.deep.eq(['A-1']);
    await expect(inTenant('t1', () => Folder.query().populate('Parent'))).to.be.rejectedWith(NotSupported, '@Recursive() is supported on a has-many relation only: Parent of Folder');
    await expect(inTenant('t1', () => Orphan.query().acrossTenants('report'))).to.be.rejectedWith(InvalidOperation, 'has no column tenant_id');
    expect(() => InvoiceView.query().acrossTenants('report')).to.throw(InvalidOperation, '(InvoiceView)');
  });

  it('needs a reason and a tenant model', () => {
    expect(() => Invoice.query().acrossTenants('  ')).to.throw(InvalidArgument, '.acrossTenants() needs a reason');
    expect(() => Carrier.query().acrossTenants('why')).to.throw(InvalidOperation, '.acrossTenants(): the query is not on a @Tenant model (Carrier)');
    expect(() => driver.select().from('invoice').acrossTenants('why')).to.throw(InvalidOperation, '(no model)');
  });

  it('takes a blank reason written past the method as no mark', async () => {
    const query = Invoice.query();
    query.Context.tenancy = { across: ' ' };
    expect(codes(await inTenant('t1', () => query))).to.deep.eq(['A-1']);
  });

  it('refuses a callback whose query is part of another statement', () => {
    expect(() =>
      Depot.query().populate('Invoice', function () {
        this.acrossTenants('report');
      }),
    ).to.throw(InvalidOperation, 'the populate callback of Invoice');
    expect(() =>
      Depot.query().leftJoin<Invoice>(
        Invoice,
        function () {
          this.where('status', 'paid');
        },
        function () {
          this.acrossTenants('report');
        },
      ),
    ).to.throw(InvalidOperation, 'a join callback');
    // The target query of a many-to-many populate is merged into the junction query.
    expect(() =>
      Invoice.query().populate('Tags', function () {
        this.acrossTenants('report');
      }),
    ).to.throw(InvalidOperation, 'the populate callback of Tags');
    expect(() =>
      Invoice.query().populate('Lines', function () {
        this.acrossTenants('report');
      }),
    ).not.to.throw();
    // A recursive relation's query is sent as a statement of its own. Only a has-many may be @Recursive() (#1581).
    expect(() =>
      Folder.query().populate('Children', function () {
        this.acrossTenants('report');
      }),
    ).not.to.throw();
  });

  it('refuses a reason that reaches a merged query past the method, when the statement runs', async () => {
    const query = everywhere(() =>
      Depot.query().populate('Invoice', function () {
        this.Context.tenancy = { across: 'past the method' };
      }),
    );
    await expect(query).to.be.rejectedWith(InvalidOperation, 'would be dropped');
  });

  it('widens the statement of a one-to-many populate from its callback, and not the query it was populated on', async () => {
    const [a1] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
    await inTenant('t1', () => InvoiceLine.insert({ invoice_id: a1.Id, sku: 'own' }));
    // A line of t2 that points at t1's invoice: only a widened statement reads it. Written past the middlewares, which
    // refuse a key of another tenant.
    await driver.execute(driver.insert().into('invoice_line').values({ tenant_id: 't2', invoice_id: a1.Id, sku: 'theirs' }));

    const loaded = await inTenant('t1', () =>
      Invoice.query().populate('Lines', function () {
        this.acrossTenants('report');
      }),
    );
    expect(codes(loaded)).to.deep.eq(['A-1']);
    expect(Array.from(loaded[0].Lines, (line) => line.sku).sort()).to.deep.eq(['own', 'theirs']);
  });

  describe('an upsert in the all-tenants scope', () => {
    const lines = async (): Promise<string[]> => (await everywhere(() => InvoiceLine.query())).map((l) => `${l.Id}:${l.sku}:${l.tenant_id}:${l.invoice_id}`).sort();
    let a1: Invoice;
    let b1: Invoice;
    let own: number;
    let theirs: number;
    let before: string[];

    // t1 owns the line "own" on A-1, t2 the line "theirs" on B-1: each upsert below names the key of "theirs".
    beforeEach(async () => {
      [a1] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
      [b1] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
      await inTenant('t1', () => InvoiceLine.insert({ invoice_id: a1.Id, sku: 'own' }));
      await inTenant('t2', () => InvoiceLine.insert({ invoice_id: b1.Id, sku: 'theirs' }));
      own = (await everywhere(() => InvoiceLine.where('sku', 'own')))[0].Id;
      theirs = (await everywhere(() => InvoiceLine.where('sku', 'theirs')))[0].Id;
      before = await lines();
    });

    it('refuses an upsert whose conflicting row belongs to another tenant, and leaves that row', async () => {
      const taken = () => ({ Id: theirs, invoice_id: a1.Id, sku: 'taken', tenant_id: 't1' });
      const forms: Array<[string, () => PromiseLike<unknown>]> = [
        ['model', () => new InvoiceLine(taken()).insert(InsertBehaviour.InsertOrUpdate)],
        ['builder', () => driver.insert().into('invoice_line').values(taken()).onDuplicate('Id').update(['sku', 'invoice_id', 'tenant_id'])],
        ['builder without the tenant column', () => driver.insert().into('invoice_line').values(taken()).onDuplicate('Id').update(['sku', 'invoice_id'])],
        ['builder of two rows', () => driver.insert().into('invoice_line').values([{ Id: own, invoice_id: a1.Id, sku: 'renamed', tenant_id: 't1' }, taken()]).onDuplicate('Id').update(['sku'])],
      ];
      for (const [name, form] of forms) {
        await expect(everywhere(form), name).to.be.rejectedWith(
          TenantMismatch,
          `tenancy-orm: insert into invoice_line with onDuplicate() conflicts on Id ${theirs} with a row of tenant "t2", written for tenant "t1"; an upsert never changes a row of another tenant`,
        );
        expect(await lines(), name).to.deep.eq(before);
      }
    });

    it('refuses a replace across tenants', async () => {
      const taken = () => ({ Id: theirs, invoice_id: a1.Id, sku: 'taken', tenant_id: 't1' });
      await expect(everywhere(() => new InvoiceLine(taken()).insert(InsertBehaviour.InsertOrReplace))).to.be.rejectedWith(NotSupported, 'tenancy-orm: insert into invoice_line with orReplace() across tenants could replace a row of another tenant');
      await expect(everywhere(() => driver.insert().into('invoice_line').values(taken()).orReplace())).to.be.rejectedWith(NotSupported, 'orReplace() across tenants');
      expect(await lines()).to.deep.eq(before);
    });

    it('updates a row of the same tenant and inserts a new key', async () => {
      await everywhere(() => new InvoiceLine({ Id: own, invoice_id: a1.Id, sku: 'renamed', tenant_id: 't1' }).insert(InsertBehaviour.InsertOrUpdate));
      await everywhere(() => driver.insert().into('invoice_line').values({ Id: 900, invoice_id: b1.Id, sku: 'new', tenant_id: 't2' }).onDuplicate('Id').update(['sku', 'tenant_id']));
      expect(await lines()).to.deep.eq([`${own}:renamed:t1:${a1.Id}`, `${theirs}:theirs:t2:${b1.Id}`, `900:new:t2:${b1.Id}`].sort());
    });

    it('still refuses an upsert inside a tenant', async () => {
      await expect(inTenant('t1', () => new InvoiceLine({ Id: theirs, invoice_id: a1.Id, sku: 'taken', tenant_id: 't1' }).insert(InsertBehaviour.InsertOrUpdate))).to.be.rejectedWith(NotSupported, 'upserts on tenant models');
      expect(await lines()).to.deep.eq(before);
    });

    it('reads the conflict rows of a large upsert in one statement the database accepts', async () => {
      const rows = Array.from({ length: 1500 }, (_, i) => ({ Id: 10_000 + i, invoice_id: a1.Id, sku: `bulk${i}`, tenant_id: 't1' }));
      await everywhere(() => driver.insert().into('invoice_line').values(rows).onDuplicate('Id').update(['sku']));
      expect((await everywhere(() => InvoiceLine.query())).length).to.eq(before.length + 1500);
    });

    const badges = async (): Promise<string[]> => (await everywhere(() => Badge.query())).map((b) => `${b.code}:${b.label}:${b.tenant_id}`);

    it('reads every part of a one-column conflict target', async () => {
      const limit = sinon.stub(driver, 'MaxBindings').value(100);
      try {
        const rows = Array.from({ length: 101 }, (_, i) => ({ Id: 50_000 + i, invoice_id: a1.Id, sku: `p${i}`, tenant_id: 't1' }));
        rows[100].Id = theirs;
        await expect(everywhere(() => driver.insert().into('invoice_line').values(rows).onDuplicate('Id').update(['sku']))).to.be.rejectedWith(TenantMismatch, 'with a row of tenant "t2"');
        expect(await lines()).to.deep.eq(before);
      } finally {
        limit.restore();
      }
    });

    it('reads every part of a composite conflict target', async () => {
      await everywhere(() => Badge.destroy().where('Id', '>', 0));
      await inTenant('t2', () => Badge.insert({ code: 'C450', label: 'L' }));
      const rows = Array.from({ length: 500 }, (_, i) => ({ code: `C${i}`, label: 'L', tenant_id: 't1' }));
      await expect(everywhere(() => driver.insert().into('badge').values(rows).onDuplicate(['label', 'code']).update(['label']))).to.be.rejectedWith(
        TenantMismatch,
        'tenancy-orm: insert into badge with onDuplicate() conflicts on label, code "L", "C450" with a row of tenant "t2", written for tenant "t1"',
      );
      expect(await badges()).to.deep.eq(['C450:L:t2']);
    });

    it('refuses a conflict on a key the database matches by its collation, not by text', async () => {
      await everywhere(() => Badge.destroy().where('Id', '>', 0));
      await inTenant('t2', () => Badge.insert({ code: 'ABC', label: 'theirs' }));
      const refused = 'tenancy-orm: insert into badge with onDuplicate() conflicts on code "ABC" with a row of tenant "t2", written for tenant "t1"';
      await expect(everywhere(() => driver.insert().into('badge').values({ code: 'abc', label: 'mine', tenant_id: 't1' }).onDuplicate('code').update(['label']))).to.be.rejectedWith(TenantMismatch, refused);
      const model = new Badge({ code: 'abc', label: 'mine', tenant_id: 't1' });
      await expect(everywhere(() => model.insert(InsertBehaviour.InsertOrUpdate))).to.be.rejectedWith(TenantMismatch, refused);
      // On the base the model took Id 1, the key of t2's row.
      expect(model.Id).to.be.oneOf([null, undefined]);
      // Rows of two tenants: the found row cannot be told apart by tenant.
      const two = [
        { code: 'abc', label: 'mine', tenant_id: 't1' },
        { code: 'xyz', label: 'other', tenant_id: 't2' },
      ];
      await expect(everywhere(() => driver.insert().into('badge').values(two).onDuplicate('code').update(['label']))).to.be.rejectedWith(TenantMismatch, 'conflicts on code "ABC" with a row of tenant "t2", written for a key it does not write by that text');
      expect(await badges()).to.deep.eq(['ABC:theirs:t2']);
    });

    it("leaves a row of another tenant written between the read and the upsert", async () => {
      const race = DI.resolve(Array.ofType(QueryMiddleware)).find((m): m is BetweenReadAndUpsert => m instanceof BetweenReadAndUpsert);
      if (race === undefined) throw new Error('BetweenReadAndUpsert is not among the query middlewares');
      race.armed = async () => {
        await driver.execute(driver.insert().into('invoice_line').values({ Id: 777, invoice_id: b1.Id, sku: 'raced', tenant_id: 't2' }));
      };
      await everywhere(() => driver.insert().into('invoice_line').values({ Id: 777, invoice_id: a1.Id, sku: 'taken', tenant_id: 't1' }).onDuplicate('Id').update(['sku', 'invoice_id', 'tenant_id']));
      expect(await lines()).to.deep.eq([...before, `777:raced:t2:${b1.Id}`].sort());
    });

    it('guards the update half with whenSame() on the tenant column, which it does not update', async () => {
      const race = DI.resolve(Array.ofType(QueryMiddleware)).find((m): m is BetweenReadAndUpsert => m instanceof BetweenReadAndUpsert);
      if (race === undefined) throw new Error('BetweenReadAndUpsert is not among the query middlewares');
      let sent: { guard: string | undefined; columns: unknown[] } | undefined;
      race.armed = (query) => {
        sent = { guard: query.DuplicateQueryBuilder.getGuard(), columns: query.DuplicateQueryBuilder.getColumnsToUpdate() };
        return Promise.resolve();
      };
      await everywhere(() => driver.insert().into('invoice_line').values({ Id: own, invoice_id: a1.Id, sku: 'renamed', tenant_id: 't1' }).onDuplicate('Id').update(['sku', 'invoice_id', 'tenant_id']));
      expect(sent).to.deep.eq({ guard: 'tenant_id', columns: ['sku', 'invoice_id'] });
    });

    it("refuses an upsert across tenants on a driver whose upsert does not declare the guard, and writes nothing", async () => {
      const real = driver.supportedFeatures();
      const features = sinon.stub(driver, 'supportedFeatures').returns({ ...real, upsertGuard: undefined });
      try {
        await expect(everywhere(() => driver.insert().into('invoice_line').values({ Id: own, invoice_id: a1.Id, sku: 'renamed', tenant_id: 't1' }).onDuplicate('Id').update(['sku']))).to.be.rejectedWith(
          NotSupported,
          "this driver's upsert cannot be kept to the written row's tenant",
        );
      } finally {
        features.restore();
      }
      expect(await lines()).to.deep.eq(before);
    });
  });

  describe("a has-many relation list's update() inside a tenant", () => {
    const lines = async (): Promise<string[]> => (await everywhere(() => InvoiceLine.query())).map((l) => `${l.sku}:${l.tenant_id}:${l.invoice_id}`).sort();
    const ownerInT1 = async (id: number): Promise<Invoice> => {
      const [owner] = await Invoice.where('Id', id).populate('Lines');
      return owner;
    };
    let a1: Invoice;
    let b1: Invoice;
    let before: string[];

    // On A-1, t1 owns the line "own" and t2 the line "foreign": every statement below would reach t2's line unconfined.
    beforeEach(async () => {
      [a1] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
      [b1] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
      await inTenant('t1', () => InvoiceLine.insert({ invoice_id: a1.Id, sku: 'own' }));
      await inTenant('t2', () => InvoiceLine.insert({ invoice_id: b1.Id, sku: 'b1' }));
      // Past the middlewares: a line of t2 on t1's invoice crosses tenants, which v4-td-07 refuses through them.
      await driver.execute(driver.insert().into('invoice_line').values({ tenant_id: 't2', invoice_id: a1.Id, sku: 'foreign' }));
      before = await lines();
    });

    it('adds a new child with the tenant of the scope', async () => {
      await inTenant('t1', async () => {
        const owner = await ownerInT1(a1.Id);
        owner.Lines.add(new InvoiceLine({ sku: 'added', tenant_id: 't1' }));
        await owner.Lines.update();
      });
      expect(await lines()).to.deep.eq([...before, `added:t1:${a1.Id}`].sort());
    });

    it("changes a loaded child of the tenant, and not the other tenant's child of the same parent", async () => {
      await inTenant('t1', async () => {
        const owner = await ownerInT1(a1.Id);
        expect(Array.from(owner.Lines, (l) => l.sku)).to.deep.eq(['own']);
        owner.Lines[0].sku = 'renamed';
        await owner.Lines.update();
      });
      expect(await lines()).to.deep.eq(before.map((l) => (l.startsWith('own:') ? `renamed:t1:${a1.Id}` : l)).sort());
    });

    it("never writes the other tenant's rows: a loaded child of t2, a new child with the key of t2's line, a child of t2's parent", async () => {
      const [theirs] = await everywhere(() => InvoiceLine.where('sku', 'b1'));
      await inTenant('t1', async () => {
        const owner = await ownerInT1(a1.Id);
        owner.Lines.add(theirs);
        await owner.Lines.update();
      });
      expect(await lines()).to.deep.eq(before);

      await expect(
        inTenant('t1', async () => {
          const owner = await ownerInT1(a1.Id);
          owner.Lines.add(new InvoiceLine({ Id: theirs.Id, sku: 'taken', tenant_id: 't1' }));
          await owner.Lines.update();
        }),
      ).to.be.rejectedWith(NotSupported, 'upserts on tenant models');
      expect(await lines()).to.deep.eq(before);

      // A parent of t2 loaded across tenants: here the child is written as a row of t1; with v4-td-07 the key of t2's
      // invoice is refused (TenantMismatch). Either way no row of t2 changes and no row of t2 appears.
      await inTenant('t1', async () => {
        b1.Lines.add(new InvoiceLine({ sku: 'x', tenant_id: 't1' }));
        await b1.Lines.update();
      }).catch((error: unknown) => {
        if (!(error instanceof TenantMismatch)) throw error;
      });
      const after = await lines();
      expect(after.filter((l) => before.includes(l))).to.deep.eq(before);
      expect([[], [`x:t1:${b1.Id}`]].map((rows) => JSON.stringify(rows))).to.include(JSON.stringify(after.filter((l) => !before.includes(l))));
      expect(after.filter((l) => l.includes(':t2:'))).to.deep.eq(before.filter((l) => l.includes(':t2:')));
    });
  });
});
