import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { Orm, QueryMiddleware, SelectQueryBuilder, extractModelDescriptor } from '@spinajs/orm';
import type { ICompilerOutput, OrmDriver, QueryBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantRequired } from '@spinajs/tenancy';
import { bootApp } from './support/app.js';
import { seedJoins } from './support/joins.js';
import { Carrier, Depot, DepotTag, Invoice, InvoiceLine, InvoiceTag, Tag } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

// What intl-orm does at order 1000: a join added after the tenancy middlewares (order 80) ran. Switched on for one call.
class LateJoin extends QueryMiddleware {
  public static armed = false;
  public order = 1000;

  public beforeQueryExecution(query: QueryBuilder): void {
    if (LateJoin.armed && query instanceof SelectQueryBuilder && query.Model === Depot) query.innerJoin('Invoice');
  }
}

const joinedByLateMiddleware = async (): Promise<Depot[]> => {
  LateJoin.armed = true;
  try {
    return await Depot.select().orderBy('name');
  } finally {
    LateJoin.armed = false;
  }
};

type CodeAndCustomer = [code: string, customer: string | null];

const customerOf = (row: Invoice): CodeAndCustomer => [row.code, row.Customer.Value?.name ?? null];
const ALL: CodeAndCustomer[] = [
  ['A-1', 'acme'],
  ['A-2', 'globex'],
  ['B-1', 'globex'],
];
const withCustomer = () => Invoice.query().populate('Customer').orderBy('code');

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

describe('TenantJoinMiddleware, joins of tenant tables', function () {
  this.timeout(30_000);

  let app: TestApp;
  let driver: OrmDriver;

  before(async () => {
    DI.register(LateJoin).as(QueryMiddleware);
    app = await bootApp();
    const connection = (await app.resolve(Orm)).Connections.get('default');
    if (!connection) throw new Error('no default connection');
    driver = connection;
    await seedJoins(driver);
  });

  after(async () => {
    await app?.dispose();
    DI.unregister(LateJoin);
  });

  it("joins only the tenant's row of a tenant model and keeps a row whose key points into another tenant", async () => {
    expect((await inTenant('t1', withCustomer)).map(customerOf)).to.deep.eq([
      ['A-1', 'acme'],
      ['A-2', null],
    ]);
    expect((await inTenant('t2', withCustomer)).map(customerOf)).to.deep.eq([['B-1', 'globex']]);
  });

  it('puts the condition into the ON of the join; a print with no scope has no tenant condition and does not throw', async () => {
    const text = (): string => sql(Invoice.query().populate('Customer'));

    expect(await inTenant('t1', async () => text())).to.contain('ON `$Invoice$`.`customer_id` = `$Customer$`.`Id` AND ( `$Customer$`.`tenant_id` = ? )');
    expect(await everywhere(async () => text())).to.not.contain('`$Customer$`.`tenant_id` = ?');
    // No scope: toDB() called by hand only prints, also a join that could not be confined. Running needs a scope.
    expect(text()).to.contain('`$Customer$`').and.not.contain('`$Customer$`.`tenant_id` = ?');
    expect(sql(Depot.select().rightJoin('Invoice'))).to.contain('RIGHT JOIN');
    await expect(Promise.resolve(Invoice.query().populate('Customer'))).to.be.rejectedWith(TenantRequired);
  });

  it("keeps an orWhere of the populate callback from matching another tenant's row", async () => {
    const pick = () =>
      Invoice.query()
        .orderBy('code')
        .populate('Customer', function () {
          this.where('name', 'none').orWhere('name', 'globex');
        });

    expect((await inTenant('t1', pick)).map((row) => row.code)).to.deep.eq([]);
    expect((await inTenant('t2', pick)).map((row) => row.code)).to.deep.eq(['B-1']);
  });

  it('filters a relation column condition through the join', async () => {
    expect(await inTenant('t1', () => Invoice.where('Customer.name', 'globex'))).to.deep.eq([]);
    expect((await inTenant('t2', () => Invoice.where('Customer.name', 'globex'))).map((row) => row.code)).to.deep.eq(['B-1']);
  });

  it('confines every join of a chain of three tenant models', async () => {
    const lines = await inTenant('t1', () => InvoiceLine.query().populate('Invoice.Customer').orderBy('sku'));

    expect(lines.map((line) => [line.sku, line.Invoice.Value?.code ?? null, line.Invoice.Value?.Customer.Value?.name ?? null])).to.deep.eq([
      ['L-a', 'A-1', 'acme'],
      ['L-x', null, null],
    ]);
  });

  it('confines a tenant model joined from a shared model, at depth one and two', async () => {
    const depots = await inTenant('t1', () => Depot.query().populate('Invoice').orderBy('name'));
    expect(depots.map((d) => [d.name, d.Invoice.Value?.code ?? null])).to.deep.eq([
      ['d0', null],
      ['d1', 'A-1'],
      ['d2', null],
      ['d3', null],
    ]);

    const parentInvoice = (rows: Depot[]) => rows.map((d) => [d.Parent.Value?.name ?? null, d.Parent.Value?.Invoice.Value?.code ?? null]);
    expect(parentInvoice(await inTenant('t1', () => Depot.where('name', 'd3').populate('Parent.Invoice')))).to.deep.eq([['d2', null]]);
    expect(parentInvoice(await inTenant('t2', () => Depot.where('name', 'd3').populate('Parent.Invoice')))).to.deep.eq([['d2', 'B-1']]);
  });

  it('confines a to-one relation populated inside a to-many one', async () => {
    const [root] = await inTenant('t1', () =>
      Depot.where('name', 'd0').populate('Children', function () {
        this.populate('Invoice');
        this.orderBy('name');
      }),
    );

    expect(Array.from(root.Children, (child) => [child.name, child.Invoice.Value?.code ?? null])).to.deep.eq([
      ['d1', 'A-1'],
      ['d2', null],
    ]);
  });

  it('applies the condition on every keyset page of a stream', async () => {
    const pages = async (): Promise<string[]> => {
      const out: string[] = [];
      for await (const row of Invoice.query().populate('Customer').order('Id').stream({ batchSize: 1 })) {
        out.push(`${row.code}:${row.Customer.Value?.name ?? '-'}`);
      }
      return out;
    };

    expect(await inTenant('t1', pages)).to.deep.eq(['A-1:acme', 'A-2:-']);
    expect(await inTenant('t2', pages)).to.deep.eq(['B-1:globex']);
  });

  it('gives a clone of a query compiled in one tenant the condition of the tenant it runs in', async () => {
    const query = withCustomer();
    await inTenant('t1', async () => sql(query));
    const copy = query.clone();
    const [mine, theirs] = await Promise.all([inTenant('t1', () => query), inTenant('t2', () => copy)]);

    expect(mine.map(customerOf)).to.deep.eq([
      ['A-1', 'acme'],
      ['A-2', null],
    ]);
    expect(theirs.map(customerOf)).to.deep.eq([['B-1', 'globex']]);
  });

  it('confines the query @FromModel builds for ?include', async () => {
    // The shape of orm-http's fromDbModelDefaultQueryFunction: the model's query on an aliased table, the key, populate(include).
    const load = async (code: string) => {
      const [row] = await Invoice.where('code', code);
      const query = Invoice.query();
      query.setTable('invoice', '$invoice');
      query.select('*');
      query.where('Id', row.Id);
      query.populate(['Customer']);
      return query.firstOrThrow(new Error('Resource not found'));
    };

    expect(customerOf(await inTenant('t1', () => load('A-2')))).to.deep.eq(['A-2', null]);
    expect(customerOf(await inTenant('t1', () => load('A-1')))).to.deep.eq(['A-1', 'acme']);
  });

  it('adds nothing in the all-tenants scope and with .acrossTenants(), and needs a scope', async () => {
    expect((await everywhere(withCustomer)).map(customerOf)).to.deep.eq(ALL);
    expect((await inTenant('t1', () => withCustomer().acrossTenants('report'))).map(customerOf)).to.deep.eq(ALL);
    await expect(Promise.resolve(Depot.query().populate('Invoice'))).to.be.rejectedWith(
      TenantRequired,
      'tenancy-orm: the join of tenant table invoice as $Invoice$ (relation Invoice) in a select on Depot needs a tenant scope: run it inside runInTenant(), or leave the scope with a declared reason',
    );
  });

  it('confines a join the caller wrote', async () => {
    const names = async (): Promise<string[]> => (await Depot.select().orderBy('name').innerJoin('Invoice')).map((depot) => depot.name);

    expect(await inTenant('t1', names)).to.deep.eq(['d1']);
    expect(await inTenant('t2', names)).to.deep.eq(['d2']);
    expect(await everywhere(names)).to.deep.eq(['d1', 'd2']);
  });

  it('confines the lazy populate() of a many-to-many list on a loaded row', async () => {
    await inTenant('t1', () => Tag.insert({ name: 'mine' }));
    await inTenant('t2', () => Tag.insert({ name: 'theirs' }));
    const [mine] = await inTenant('t1', () => Tag.query());
    const [theirs] = await inTenant('t2', () => Tag.query());
    const [a1] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
    // A-1 of t1: a t1 link to t1's tag; and, written past the middlewares because the foreign-key check refuses them,
    // a t1 link whose tag_id points at t2's tag and a link row of t2 on A-1.
    await inTenant('t1', () => InvoiceTag.insert({ invoice_id: a1.Id, tag_id: mine.Id }));
    await driver.execute(driver.insert().into('invoice_tag').values({ tenant_id: 't1', invoice_id: a1.Id, tag_id: theirs.Id }));
    await driver.execute(driver.insert().into('invoice_tag').values({ tenant_id: 't2', invoice_id: a1.Id, tag_id: theirs.Id }));
    const names = (): string[] => Array.from(a1.Tags, (tag) => tag.name);

    await inTenant('t1', () => a1.Tags.populate());
    expect(names()).to.deep.eq(['mine']);

    await everywhere(() => a1.Tags.populate());
    expect([...new Set(names())].sort()).to.deep.eq(['mine', 'theirs']);
  });

  it("confines the target a whereExist on a many-to-many relation joins, so another tenant's tag is never found", async () => {
    await inTenant('t1', () => Tag.insert({ name: 'own' }));
    await inTenant('t2', () => Tag.insert({ name: 'foreign' }));
    const [own] = await inTenant('t1', () => Tag.where('name', 'own'));
    const [foreign] = await inTenant('t2', () => Tag.where('name', 'foreign'));
    const [a1] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
    const [a2] = await inTenant('t1', () => Invoice.where('code', 'A-2'));
    // Links of t1: A-1 to t2's tag (bad data the foreign-key check refuses, so written past the middlewares), A-2 to t1's own tag.
    await driver.execute(driver.insert().into('invoice_tag').values({ tenant_id: 't1', invoice_id: a1.Id, tag_id: foreign.Id }));
    await inTenant('t1', () => InvoiceTag.insert({ invoice_id: a2.Id, tag_id: own.Id }));
    const tagged = (name: string) => async (): Promise<string[]> =>
      (
        await Invoice.where('status', 'open').whereExist('Tags', function () {
          this.where('name', name);
        })
      ).map((row) => row.code);

    expect(await inTenant('t1', tagged('foreign'))).to.deep.eq([]);
    expect(await inTenant('t1', tagged('own'))).to.deep.eq(['A-2']);
    expect(await everywhere(tagged('foreign'))).to.deep.eq(['A-1']);
  });

  it('refuses a join it cannot confine', async () => {
    await expect(inTenant('t1', () => Depot.select().rightJoin('Invoice'))).to.be.rejectedWith(NotSupported, 'is a RIGHT JOIN, which also returns joined rows its ON does not match');
    await expect(inTenant('t1', () => Depot.select().fullOuterJoin('Invoice'))).to.be.rejectedWith(NotSupported, 'is a FULL OUTER JOIN, which also returns joined rows its ON does not match');
    await expect(inTenant('t1', () => Depot.select().crossJoin('Invoice'))).to.be.rejectedWith(NotSupported, 'is a CROSS JOIN, which also returns joined rows its ON does not match');
    await expect(inTenant('t1', () => Depot.select().rightOuterJoin('Invoice'))).to.be.rejectedWith(NotSupported, 'is a RIGHT OUTER JOIN, which also returns joined rows its ON does not match');
    // A right join the caller writes with a many-to-many relation is no junction select: still refused.
    const tags = extractModelDescriptor(Invoice)?.Relations.get('Tags');
    await expect(
      inTenant('t1', () => Invoice.select().rightJoin({ joinModel: Tag, joinTableForeignKey: 'Id', sourceTablePrimaryKey: 'Id', relation: tags })),
    ).to.be.rejectedWith(NotSupported, 'is a RIGHT JOIN');
    await expect(inTenant('t1', () => Depot.select().innerJoin('View'))).to.be.rejectedWith(NotSupported, 'does not read it through a tenant model (InvoiceView)');
    const byName = async (): Promise<string[]> =>
      (await Depot.select().orderBy('name').innerJoin({ joinTable: 'invoice', joinTableAlias: 'inv', sourceTablePrimaryKey: 'invoice_id', joinTableForeignKey: 'Id', joinTableDriver: driver })).map((depot) => depot.name);
    expect(await inTenant('t1', byName)).to.deep.eq(['d1']);
    expect(await inTenant('t2', byName)).to.deep.eq(['d2']);
    expect(await everywhere(byName)).to.deep.eq(['d1', 'd2']);
    await expect(
      inTenant('t1', () => Depot.select().innerJoin({ joinTable: 'main.Invoice', joinTableAlias: 'inv', sourceTablePrimaryKey: 'invoice_id', joinTableForeignKey: 'Id', joinTableDriver: driver })),
    ).to.be.rejectedWith(InvalidOperation, 'names a table a database may take for tenant table invoice of Invoice');
    await expect(Promise.resolve(Depot.select().innerJoin('Invoice'))).to.be.rejectedWith(TenantRequired, 'needs a tenant scope');
  });

  it("refuses a join by table name whose relation's model maps another table", async () => {
    const invoice = extractModelDescriptor(Depot)?.Relations.get('Invoice');
    const joinAs = (joinTable: string) => () =>
      Depot.select().orderBy('name').innerJoin({ joinTable, joinTableAlias: 'j', sourceTablePrimaryKey: 'invoice_id', joinTableForeignKey: 'Id', joinTableDriver: driver, relation: invoice });
    await expect(inTenant('t1', joinAs('carrier'))).to.be.rejectedWith(
      NotSupported,
      'tenancy-orm: the join of tenant table carrier as j (relation Invoice) in a select on Depot follows a relation to Invoice, whose table is invoice, not carrier',
    );
    expect((await inTenant('t1', joinAs('INVOICE'))).map((depot) => depot.name)).to.deep.eq(['d1']);
  });

  it('refuses the right join into a junction that is no tenant model, written by hand or by whereExist()', async () => {
    const [d1] = await Depot.where('name', 'd1');
    const [own] = await inTenant('t1', () => Tag.insert({ name: 'depot own' }).then(() => Tag.where('name', 'depot own')));
    await DepotTag.insert({ depot_id: d1.Id, tag_id: own.Id });
    const tags = extractModelDescriptor(Depot)?.Relations.get('Tags');
    // Written from the junction model: every tag that matches no link comes back as an unmatched right-side row.
    const fromJunction = () => DepotTag.select().rightJoin({ joinModel: Tag, joinTableForeignKey: 'Id', sourceTablePrimaryKey: 'tag_id', relation: tags });
    const tagged = () => Depot.where('name', 'd1').whereExist('Tags', function () {
      this.where('name', 'depot own');
    });

    await expect(inTenant('t1', fromJunction)).to.be.rejectedWith(NotSupported, 'is a RIGHT JOIN');
    await expect(inTenant('t1', tagged)).to.be.rejectedWith(NotSupported, 'is a RIGHT JOIN');
    expect((await everywhere(tagged)).map((depot) => depot.name)).to.deep.eq(['d1']);
  });

  it('confines a join written inside a populate callback', async () => {
    const parent = (tenant: string) =>
      inTenant(tenant, () =>
        Depot.where('name', 'd3').populate('Parent', function () {
          this.innerJoin('Invoice');
        }),
      );

    expect((await parent('t1')).map((depot) => depot.Parent.Value?.name ?? null)).to.deep.eq([null]);
    expect((await parent('t2')).map((depot) => depot.Parent.Value?.name ?? null)).to.deep.eq(['d2']);
  });

  it('confines a join a later middleware adds', async () => {
    const names = async (): Promise<string[]> => (await joinedByLateMiddleware()).map((depot) => depot.name);

    expect(await inTenant('t1', names)).to.deep.eq(['d1']);
    expect(await inTenant('t2', names)).to.deep.eq(['d2']);
  });

  describe('with no tenant scope', () => {
    const withInvoice = () => Depot.query().populate('Invoice');
    const printedFirst = () => {
      const query = withInvoice();
      sql(query);
      return query;
    };
    const streamed = async (): Promise<string[]> => {
      const out: string[] = [];
      for await (const depot of withInvoice().order('Id').stream({ batchSize: 1 })) out.push(depot.name);
      return out;
    };
    const onTheDriver = (): unknown => {
      const query = Depot.select().innerJoin('Invoice');
      if (!(query instanceof SelectQueryBuilder)) throw new Error('not a select builder');
      return driver.execute(query);
    };

    const executions: ReadonlyArray<readonly [path: string, run: () => unknown]> = [
      ['a to-one populate nested in a to-one populate', () => Depot.query().populate('Parent.Invoice')],
      [
        'a to-one populate inside a to-many populate',
        () =>
          Depot.where('name', 'd0').populate('Children', function () {
            this.populate('Invoice');
          }),
      ],
      ['a query that was printed first', printedFirst],
      ['a clone of a query that was printed first', () => printedFirst().clone()],
      ['every page of a keyset stream', streamed],
      ['a builder run through driver.execute()', onTheDriver],
      ['a join inside a sub-select', () => Carrier.query().whereExist(Depot.select().innerJoin('Invoice'))],
      ['a join a later middleware adds', joinedByLateMiddleware],
    ];

    for (const [path, run] of executions) {
      it(`refuses ${path}`, async () => {
        await expect(Promise.resolve().then(run)).to.be.rejectedWith(TenantRequired, 'the join of tenant table invoice');
      });
    }
  });
});
