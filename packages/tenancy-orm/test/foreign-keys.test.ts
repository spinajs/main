import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidOperation } from '@spinajs/exceptions';
import { Orm, QueryBuilder, QueryContext, RawQuery } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantMismatch } from '@spinajs/tenancy';
import sinon from 'sinon';
import { recordProcessBridges } from '../src/index.js';
import { bootApp } from './support/app.js';
import { Carrier, Depot, Folder, Invoice, InvoiceLine, InvoiceTag, Tag } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** The statements `fn` sends, by kind, in order. */
async function sent(driver: OrmDriver, fn: () => Promise<unknown>): Promise<string[]> {
  const kinds: string[] = [];
  const stub = sinon.stub(driver, 'execute').callsFake(async (builder) => {
    if (builder instanceof QueryBuilder) kinds.push(builder.QueryContext === QueryContext.Select ? `select ${String(builder.Table)}` : `write ${String(builder.Table)}`);
    const result: unknown = await stub.wrappedMethod.call(driver, builder);
    return result;
  });
  try {
    await fn();
  } finally {
    stub.restore();
  }
  return kinds;
}

const links = async (): Promise<string[]> => (await everywhere(() => InvoiceTag.query())).map((row) => `${row.note}:${row.tenant_id}:${row.tag_id}`).sort();

// t1 owns invoice A-1 and tag `mine`, t2 owns invoice B-1 and tag `theirs`: every write below would link a t1 row to a t2 row without the check.
describe('TenantScopeMiddleware, foreign keys to a tenant model', function () {
  this.timeout(30_000);

  let app: TestApp;
  let driver: OrmDriver;
  let ours: { invoice: number; tag: number };
  let theirs: { invoice: number; tag: number };

  before(async () => {
    app = await bootApp();
    const connection = (await app.resolve(Orm)).Connections.get('default');
    if (!connection) throw new Error('no default connection');
    driver = connection;
    // The Orm resolves before the migrations, so its write of the bridges other files registered fails and is retried in
    // the background at a later tenant entry, inside a test that counts statements. Written now, it is not retried.
    await recordProcessBridges();
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await everywhere(async () => {
      for (const model of [InvoiceTag, InvoiceLine, Invoice, Tag, Folder]) await model.destroy().where('Id', '>', 0);
    });
    await Depot.destroy().where('Id', '>', 0);
    await Carrier.destroy().where('Id', '>', 0);
    await inTenant('t1', () => Invoice.insert({ code: 'A-1', status: 'open' }));
    await inTenant('t1', () => Tag.insert({ name: 'mine' }));
    await inTenant('t2', () => Invoice.insert({ code: 'B-1', status: 'open' }));
    await inTenant('t2', () => Tag.insert({ name: 'theirs' }));
    const invoices = await everywhere(() => Invoice.query());
    const tags = await everywhere(() => Tag.query());
    const idOf = <T extends { Id: number; tenant_id: string }>(rows: T[], tenant: string): number => rows.find((row) => row.tenant_id === tenant)!.Id;
    ours = { invoice: idOf(invoices, 't1'), tag: idOf(tags, 't1') };
    theirs = { invoice: idOf(invoices, 't2'), tag: idOf(tags, 't2') };
    await inTenant('t1', () => InvoiceTag.insert({ invoice_id: ours.invoice, tag_id: ours.tag, note: 'own' }));
  });

  const refused = (verb: string, key: string, value: number, table: string, tenant: string): string =>
    `tenancy-orm: ${verb} on invoice_tag sets ${key} ${value}, which names no row of ${table} in tenant "${tenant}"`;

  describe('refuses a key that names a row of another tenant, and writes nothing', () => {
    it('an insert', async () => {
      await expect(inTenant('t1', () => InvoiceTag.insert({ invoice_id: ours.invoice, tag_id: theirs.tag, note: 'x' }))).to.be.rejectedWith(TenantMismatch, refused('insert', 'tag_id', theirs.tag, 'tag', 't1'));
      expect(await links()).to.deep.eq([`own:t1:${ours.tag}`]);
    });

    it('update() of a loaded model', async () => {
      const [link] = await inTenant('t1', () => InvoiceTag.where('note', 'own'));
      link.tag_id = theirs.tag;

      await expect(inTenant('t1', () => link.update())).to.be.rejectedWith(TenantMismatch, refused('update', 'tag_id', theirs.tag, 'tag', 't1'));
      expect(await links()).to.deep.eq([`own:t1:${ours.tag}`]);
    });

    it('an update by where', async () => {
      await expect(inTenant('t1', () => InvoiceTag.update({ tag_id: theirs.tag }).where('note', 'own'))).to.be.rejectedWith(TenantMismatch, refused('update', 'tag_id', theirs.tag, 'tag', 't1'));
      expect(await links()).to.deep.eq([`own:t1:${ours.tag}`]);
    });

    it('update(data) with the relation in the data', async () => {
      const [link] = await inTenant('t1', () => InvoiceTag.where('note', 'own'));

      await expect(inTenant('t1', () => link.update(JSON.parse(`{"Tag":{"Id":${theirs.tag}}}`) as Partial<InvoiceTag>))).to.be.rejectedWith(TenantMismatch, refused('update', 'tag_id', theirs.tag, 'tag', 't1'));
      expect(await links()).to.deep.eq([`own:t1:${ours.tag}`]);
    });

    it('an insert without a model', async () => {
      await expect(inTenant('t1', () => driver.insert().into('invoice_tag').values({ invoice_id: ours.invoice, tag_id: theirs.tag, note: 'raw' }))).to.be.rejectedWith(
        TenantMismatch,
        refused('insert', 'tag_id', theirs.tag, 'tag', 't1'),
      );
      expect(await links()).to.deep.eq([`own:t1:${ours.tag}`]);
    });

    it('an insert in the all-tenants scope: the row of t1 names a tag of t2', async () => {
      await expect(everywhere(() => InvoiceTag.insert({ tenant_id: 't1', invoice_id: ours.invoice, tag_id: theirs.tag, note: 'x' }))).to.be.rejectedWith(TenantMismatch, refused('insert', 'tag_id', theirs.tag, 'tag', 't1'));
      expect(await links()).to.deep.eq([`own:t1:${ours.tag}`]);
    });

    it('an update in the all-tenants scope: the row it changes is of t1', async () => {
      await expect(everywhere(() => InvoiceTag.update({ tag_id: theirs.tag }).where('note', 'own'))).to.be.rejectedWith(TenantMismatch, refused('update', 'tag_id', theirs.tag, 'tag', 't1'));
      expect(await links()).to.deep.eq([`own:t1:${ours.tag}`]);
    });

    it('a key that names no row at all, inside a tenant, the same way', async () => {
      await expect(inTenant('t1', () => InvoiceTag.insert({ invoice_id: ours.invoice, tag_id: 999, note: 'x' }))).to.be.rejectedWith(TenantMismatch, refused('insert', 'tag_id', 999, 'tag', 't1'));
    });

    it('raw SQL for the key, which cannot be shown to name a row of the tenant', async () => {
      await expect(inTenant('t1', () => driver.update().in('invoice_tag').update({ tag_id: RawQuery.create(String(theirs.tag)) }).where('note', 'own'))).to.be.rejectedWith(
        InvalidOperation,
        'tenancy-orm: update on invoice_tag sets tag_id to raw SQL, so the tenant of the row it names cannot be shown; set it to a value',
      );
      expect(await links()).to.deep.eq([`own:t1:${ours.tag}`]);
    });

    it('an increment of the key, through the driver and through the model', async () => {
      await expect(inTenant('t1', () => driver.update().in('invoice_tag').increment('tag_id', theirs.tag - ours.tag).where('note', 'own'))).to.be.rejectedWith(InvalidOperation, 'increments tag_id');
      await expect(inTenant('t1', () => InvoiceTag.update({ note: 'own' }).increment('tag_id', theirs.tag - ours.tag).where('note', 'own'))).to.be.rejectedWith(InvalidOperation, 'increments tag_id');
      expect(await links()).to.deep.eq([`own:t1:${ours.tag}`]);
    });

    it('an insert of rows of two tenants in the all-tenants scope: each row against its own tenant', async () => {
      await expect(
        everywhere(() =>
          InvoiceTag.insert([
            { tenant_id: 't1', invoice_id: ours.invoice, tag_id: ours.tag, note: 'a' },
            { tenant_id: 't2', invoice_id: ours.invoice, tag_id: ours.tag, note: 'b' },
          ]),
        ),
      ).to.be.rejectedWith(TenantMismatch, 'in tenant "t2"');
      expect(await links()).to.deep.eq([`own:t1:${ours.tag}`]);
    });

    it('a statement marked .acrossTenants() with no scope: checked against the row it changes', async () => {
      await InvoiceTag.update({ tag_id: ours.tag }).where('note', 'own').acrossTenants('fix');
      await expect(Promise.resolve(InvoiceTag.update({ tag_id: theirs.tag }).where('note', 'own').acrossTenants('fix'))).to.be.rejectedWith(TenantMismatch, 'in tenant "t1"');
      expect(await links()).to.deep.eq([`own:t1:${ours.tag}`]);
    });

    it('the key of a child whose relation is declared only on the parent (@HasMany)', async () => {
      await expect(inTenant('t1', () => InvoiceLine.insert({ invoice_id: theirs.invoice, sku: 'x' }))).to.be.rejectedWith(
        TenantMismatch,
        `tenancy-orm: insert on invoice_line sets invoice_id ${theirs.invoice}, which names no row of invoice in tenant "t1"`,
      );
      await inTenant('t1', () => InvoiceLine.insert({ invoice_id: ours.invoice, sku: 'own' }));
      expect((await everywhere(() => InvoiceLine.query())).map((row) => `${row.sku}:${row.tenant_id}:${row.invoice_id}`)).to.deep.eq([`own:t1:${ours.invoice}`]);
    });

    it('a subclass of the parent with a table of its own: the child names a row of the parent only', async () => {
      await inTenant('t1', () => InvoiceLine.insert({ invoice_id: ours.invoice, sku: 'own' }));
      await expect(inTenant('t1', () => InvoiceLine.insert({ invoice_id: theirs.invoice, sku: 'x' }))).to.be.rejectedWith(TenantMismatch, 'which names no row of invoice in tenant "t1"');
    });

    it('a self reference of a recursive relation', async () => {
      await inTenant('t2', () => Folder.insert({ name: 'root' }));
      const [root] = await inTenant('t2', () => Folder.query());

      await expect(inTenant('t1', () => Folder.insert({ name: 'child', parent_id: root.Id }))).to.be.rejectedWith(TenantMismatch, `tenancy-orm: insert on folder sets parent_id ${root.Id}, which names no row of folder in tenant "t1"`);
    });
  });

  describe('takes', () => {
    it('a key of the same tenant, on an insert and an update', async () => {
      await inTenant('t1', () => InvoiceTag.insert({ invoice_id: ours.invoice, tag_id: ours.tag, note: 'more' }));
      await inTenant('t1', () => InvoiceTag.update({ note: 'renamed' }).where('note', 'more'));
      await everywhere(() => InvoiceTag.insert({ tenant_id: 't2', invoice_id: theirs.invoice, tag_id: theirs.tag, note: 'all' }));

      expect(await links()).to.deep.eq([`all:t2:${theirs.tag}`, `own:t1:${ours.tag}`, `renamed:t1:${ours.tag}`]);
    });

    it('a key set to NULL', async () => {
      await inTenant('t1', () => Folder.insert({ name: 'root', parent_id: null }));

      expect((await inTenant('t1', () => Folder.query())).map((row) => row.name)).to.deep.eq(['root']);
    });

    it('a key to a shared model, unchecked', async () => {
      await Carrier.insert({ name: 'post' });
      const [carrier] = await Carrier.query();

      expect(await sent(driver, () => inTenant('t1', () => Invoice.insert({ code: 'A-2', status: 'open', carrier_id: carrier.Id })))).to.deep.eq(['write invoice']);
    });

    it('a shared model with a key to a tenant model: not checked, as the docs say', async () => {
      await inTenant('t1', () => Depot.insert({ name: 'd', invoice_id: theirs.invoice }));

      expect((await Depot.query()).map((row) => row.invoice_id)).to.deep.eq([theirs.invoice]);
    });

    it('a parent inserted earlier in the same transaction: the check reads it there', async () => {
      await inTenant('t1', () =>
        Invoice.transaction(async () => {
          const invoice = new Invoice({ code: 'A-3', status: 'open', tenant_id: 't1' });
          await invoice.insert();
          await InvoiceTag.insert({ invoice_id: invoice.Id, tag_id: ours.tag, note: 'same transaction' });
        }),
      );

      const [saved] = await inTenant('t1', () => InvoiceTag.where('note', 'same transaction'));
      const [parent] = await inTenant('t1', () => Invoice.where('code', 'A-3'));
      expect(saved.invoice_id).to.eq(parent.Id);
    });
  });

  describe('costs', () => {
    it('one select per key the write sets', async () => {
      expect(await sent(driver, () => inTenant('t1', () => InvoiceTag.insert({ invoice_id: ours.invoice, tag_id: ours.tag, note: 'two keys' })))).to.deep.eq(['select invoice', 'select tag', 'write invoice_tag']);
      expect(await sent(driver, () => inTenant('t1', () => InvoiceTag.update({ tag_id: ours.tag }).where('note', 'own')))).to.deep.eq(['select tag', 'write invoice_tag']);
    });

    it('in the all-tenants scope an update first reads the tenants of the rows it changes', async () => {
      expect(await sent(driver, () => everywhere(() => InvoiceTag.update({ tag_id: ours.tag }).where('note', 'own')))).to.deep.eq(['select invoice_tag', 'select tag', 'write invoice_tag']);
    });

    // Counts reads of the rows the check selects instead of timing: a match that compares every written key with every
    // row read reads them N times each (about N² reads), a lookup reads each a few times.
    it('reads each row it selects a fixed number of times, whatever the number of rows written', async () => {
      const count = 2000;
      await inTenant('t1', () => Tag.insert(Array.from({ length: count }, (_, i) => ({ name: `bulk ${i}` }))));
      const bulk = (await inTenant('t1', () => Tag.where('name', 'like', 'bulk %'))).map((tag) => tag.Id);
      let reads = 0;
      const stub = sinon.stub(driver, 'execute').callsFake(async (builder) => {
        const result: unknown = await stub.wrappedMethod.call(driver, builder);
        if (!(builder instanceof QueryBuilder) || builder.QueryContext !== QueryContext.Select || builder.Table !== 'tag' || !Array.isArray(result)) return result;
        return result.map((row: object) => new Proxy(row, { get: (target, key): unknown => ((reads += 1), Reflect.get(target, key)) }));
      });
      try {
        await inTenant('t1', () => InvoiceTag.insert(bulk.map((tag_id) => ({ invoice_id: ours.invoice, tag_id, note: 'bulk' }))));
      } finally {
        stub.restore();
      }

      expect(bulk).to.have.length(count);
      expect(reads).to.be.greaterThan(0).and.lessThan(10 * count);
    });

    it('one select for a key declared by both a @BelongsTo on the child and a @HasMany on the parent', async () => {
      await inTenant('t1', () => Folder.insert({ name: 'root' }));
      const [rootOfT1] = await inTenant('t1', () => Folder.where('name', 'root'));

      expect(await sent(driver, () => inTenant('t1', () => Folder.insert({ name: 'child', parent_id: rootOfT1.Id })))).to.deep.eq(['select folder', 'write folder']);
    });

    it('none for a write that sets no such key', async () => {
      expect(await sent(driver, () => inTenant('t1', () => InvoiceTag.update({ note: 'renamed' }).where('note', 'own')))).to.deep.eq(['write invoice_tag']);
      expect(await sent(driver, () => inTenant('t1', () => Invoice.insert({ code: 'A-4', status: 'open' })))).to.deep.eq(['write invoice']);
    });
  });
});
