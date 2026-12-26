import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument } from '@spinajs/exceptions';
import { QueryStatement, WhereBoolean, extractModelDescriptor } from '@spinajs/orm';
import type { IColumnDescriptor, IQueryStatementResult, ISelectQueryBuilder, IWhereBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { Lazy } from '@spinajs/util';
import { bootApp } from './support/app.js';
import { Invoice, InvoiceLine } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Query = ISelectQueryBuilder<Invoice[]>;
type Where = IWhereBuilder<Invoice[]>;

const CODES = ['A-1', 'A-2', 'B-1', 'B-2'];

/** A condition class of an application, which extends no statement of the ORM. */
class AppCondition extends QueryStatement {
  constructor(private readonly aggregate: boolean, private readonly sql: string) {
    super();
    this.IsAggregate = aggregate;
  }

  public clone(): AppCondition {
    return new AppCondition(this.aggregate, this.sql);
  }

  public build(): IQueryStatementResult {
    return { Statements: [this.sql], Bindings: [] };
  }
}

const grouped = () => Invoice.query().groupBy('code');

function withApp<T extends Pick<Query, 'Statements'>>(query: T, aggregate: boolean, sql: string, boolean = WhereBoolean.AND): T {
  const condition = new AppCondition(aggregate, sql);
  condition.Boolean = boolean;
  query.Statements.push(condition);
  return query;
}

// Each condition matches the rows of both tenants, so only the tenant filter keeps those of t2 out.
const confined: Record<string, () => Query> = {
  where: () => grouped().where('code', '!=', 'x'),
  whereIn: () => grouped().whereIn('code', CODES),
  whereNotIn: () => grouped().whereNotIn('code', ['x']),
  whereBetween: () => grouped().whereBetween('code', ['A', 'Z']),
  whereInSet: () => grouped().whereInSet('code', CODES),
  whereNotNull: () => grouped().whereNotNull('code'),
  'whereIn beside a where condition': () => grouped().where('status', '!=', 'x').whereIn('code', CODES),
  'whereIn beside an OR of where conditions': () => grouped().where('status', 'x').orWhere('status', '!=', 'x').whereIn('code', CODES),
  'whereIn under an OR': () => grouped().where('code', 'x').orWhere('code', '!=', 'x').whereIn('code', CODES),
  'whereIn before an OR': () => grouped().whereIn('code', ['x']).orWhere('code', '!=', 'x'),
  'whereBetween before an OR': () => grouped().whereBetween('code', ['x', 'y']).orWhere('code', '!=', 'x'),
  'whereNotIn before an OR': () => grouped().whereNotIn('code', CODES).orWhere('code', '!=', 'x'),
  'whereInSet before an OR': () => grouped().whereInSet('code', ['x']).orWhere('code', '!=', 'x'),
  'an exists sub-query with whereIn': () => Invoice.query().whereExist(grouped().whereIn('code', CODES)),
  'an exists sub-query beside an OR': () => grouped().where('status', 'x').orWhere('status', '!=', 'x').whereExist(InvoiceLine.query().where('sku', 'x').orWhere('sku', '!=', 'x')),
  'an aggregate condition of an application': () => withApp(grouped(), true, '1 = 1'),
  'an aggregate condition of an application with an OR in its SQL': () => withApp(grouped(), true, '1 = 0 OR 1 = 1'),
  'an aggregate condition of an application under an OR': () => withApp(grouped().whereIn('code', ['x']), true, '1 = 1', WhereBoolean.OR),
  'a where condition of an application under an OR': () => withApp(grouped().where('status', 'x'), false, '1 = 1', WhereBoolean.OR),
  'a where condition of an application with an OR in its SQL': () => withApp(grouped(), false, '1 = 0 OR 1 = 1'),
  'a Lazy under an OR': () =>
    grouped()
      .where('status', 'x')
      .orWhere(Lazy.oF(function (this: Where) {
        this.where('status', 'x').orWhere('status', '!=', 'x');
      }))
      .whereIn('code', CODES),
};

const refused: Record<string, () => PromiseLike<unknown>> = {
  'an OR between WHERE and HAVING': () => grouped().where('status', 'x').orWhere('code', 'x').whereIn('code', CODES),
  'whereIn in a group': () =>
    grouped().where(function (this: Where) {
      this.whereIn('code', CODES).orWhere('code', '!=', 'x');
    }),
  'whereIn in a Lazy': () =>
    grouped().orWhere(Lazy.oF(function (this: Where) {
      this.whereIn('code', CODES);
    })),
  'an update with whereIn': () => Invoice.update({ status: 'void' }).whereIn('code', CODES),
  'an update with whereBetween and an OR': () => Invoice.update({ status: 'void' }).whereBetween('code', ['A', 'Z']).orWhere('status', '!=', 'x'),
  'a delete with whereIn': () => Invoice.destroy().whereIn('code', CODES),
  'a delete with whereInSet and an OR': () => Invoice.destroy().whereInSet('code', CODES).orWhere('status', '!=', 'x'),
  'an update with an aggregate condition of an application': () => withApp(Invoice.update({ status: 'void' }), true, '1 = 0'),
  'a delete with an aggregate condition of an application': () => withApp(Invoice.destroy(), true, '1 = 0'),
};

describe('TenantScopeMiddleware, conditions on an aggregate column', function () {
  this.timeout(30_000);

  let app: TestApp;
  let column: IColumnDescriptor;

  const stored = async (): Promise<string[]> => (await everywhere(() => Invoice.query())).map((row) => `${row.tenant_id}:${row.code}:${row.status}`).sort();

  before(async () => {
    app = await bootApp();
    for (const [tenant, codes] of [['t1', ['A-1', 'A-2']], ['t2', ['B-1', 'B-2']]] as const) {
      await inTenant(tenant, () => Invoice.insert(codes.map((code) => ({ code, status: 'open' }))));
      const [invoice] = await inTenant(tenant, () => Invoice.query());
      await inTenant(tenant, () => InvoiceLine.insert({ invoice_id: invoice.Id, sku: `S-${tenant}` }));
    }

    const code = extractModelDescriptor(Invoice)?.Columns.find((c) => c.Name === 'code');
    if (!code) throw new Error('invoice.code is not mapped');
    column = code;
    column.Aggregate = true;
  });

  after(async () => {
    // The descriptor outlives this file.
    if (column) column.Aggregate = false;
    await app?.dispose();
  });

  for (const [name, query] of Object.entries(confined)) {
    it(`${name}: reads the rows of the tenant and no other`, async () => {
      const read = async (rows: Promise<Invoice[]>) => (await rows).map((row) => `${row.tenant_id}:${row.code}`).sort();
      expect(await read(everywhere(query)), 'without a tenant').to.deep.eq(['t1:A-1', 't1:A-2', 't2:B-1', 't2:B-2']);
      expect(await read(inTenant('t1', query)), 'as t1').to.deep.eq(['t1:A-1', 't1:A-2']);
      expect(await read(inTenant('t2', query)), 'as t2').to.deep.eq(['t2:B-1', 't2:B-2']);
    });
  }

  for (const [name, query] of Object.entries(refused)) {
    it(`${name}: is refused and changes nothing`, async () => {
      const before = await stored();
      await expect(inTenant('t1', query)).to.be.rejectedWith(InvalidArgument);
      expect(await stored()).to.deep.eq(before);
    });
  }
});
