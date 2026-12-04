import 'mocha';
import { expect } from 'chai';
import { Container, DI, Inject, NewInstance } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { Lazy } from '@spinajs/util';
import { BelongsToRelation, extractModelDescriptor, ManyToManyRelation, OrmRelation, QueryRelation, QueryStatement, RawQuery, readSet, SelectQueryBuilder, VirtualRelation } from '@spinajs/orm';
import type { IOrmRelation, IQueryStatement, IQueryStatementResult, IRelationDescriptor, ReadSet, ReadSetOptions } from '@spinajs/orm';
import { db } from './common.js';
import { bootUow, registerUowConnection, UowClient, UowNode, UowOrder } from './uowFixture.js';

class CustomStatement extends QueryStatement {
  public build(): IQueryStatementResult {
    return { Statements: ['1 = 1'], Bindings: [] };
  }

  public clone(): IQueryStatement {
    return new CustomStatement();
  }
}

@NewInstance()
@Inject(Container)
class CustomRelation extends OrmRelation {
  public compile(): void {}

  public execute(): void {}

  public executeOnQuery(): void {}
}

const orderPartition: ReadSetOptions = { partitions: (table) => (table === 'uow_order' ? ['client_id'] : undefined) };

function clientRelation(): IRelationDescriptor {
  const relation = extractModelDescriptor(UowOrder)?.Relations.get('Client');
  if (!relation) {
    throw new Error('UowOrder has no Client relation');
  }

  return relation;
}

/** A model's static query is typed by its interface (`model.ts:522`); `readSet` takes the class. */
function sel<Q extends object>(query: Q): Q & SelectQueryBuilder {
  if (!(query instanceof SelectQueryBuilder)) {
    throw new Error('not a select builder');
  }

  return query;
}

function withRelation(relation: Class<IOrmRelation>): object {
  const query = UowOrder.query();
  query.Relations.push(query.Container.resolve<IOrmRelation>(relation, [query, clientRelation()]));
  return query;
}

function tablesOf(query: object, options?: ReadSetOptions): ReadSet['tables'] {
  const read = readSet(sel(query), options);
  expect(read.opaque).to.eq(false);
  return read.tables;
}

describe('readSet', function () {
  this.timeout(10000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
  });

  afterEach(() => DI.clearCache());

  it('reads one row for a lookup by primary key', () => {
    expect(tablesOf(UowOrder.where('Id', 1))).to.deep.equal([{ table: 'uow_order', kind: 'row', keys: ['1'] }]);
  });

  it('reads the rows of a primary key list, once each', () => {
    expect(tablesOf(UowOrder.query().whereIn('Id', [2, 1, 2]))).to.deep.equal([{ table: 'uow_order', kind: 'row', keys: ['2', '1'] }]);
  });

  it('prefers the primary key to a partition term', () => {
    expect(tablesOf(UowOrder.where('client_id', 5).where('Id', 1), orderPartition)).to.deep.equal([{ table: 'uow_order', kind: 'row', keys: ['1'] }]);
  });

  it('reads a partition for an equality term', () => {
    expect(tablesOf(UowOrder.where('client_id', 5))).to.deep.equal([{ table: 'uow_order', kind: 'part', column: 'client_id', values: ['5'] }]);
  });

  it('reads several partitions for an IN term', () => {
    expect(tablesOf(UowOrder.query().whereIn('client_id', [5, 6]).where('Total', '>', 10))).to.deep.equal([{ table: 'uow_order', kind: 'part', column: 'client_id', values: ['5', '6'] }]);
  });

  it('takes the first term on a column the partitions option allows', () => {
    const query = () => UowOrder.where('Total', 10).where('client_id', 5);

    expect(tablesOf(query())).to.deep.equal([{ table: 'uow_order', kind: 'part', column: 'Total', values: ['10'] }]);
    expect(tablesOf(query(), orderPartition)).to.deep.equal([{ table: 'uow_order', kind: 'part', column: 'client_id', values: ['5'] }]);
  });

  it('counts a term inside a group of AND terms', () => {
    const query = UowOrder.query()
      .where(function () {
        this.where('client_id', 5);
      })
      .where('Total', '>', 1);

    expect(tablesOf(query, orderPartition)).to.deep.equal([{ table: 'uow_order', kind: 'part', column: 'client_id', values: ['5'] }]);
  });

  it('keeps a partition term beside the one group a tenant filter makes of the caller conditions', () => {
    const query = sel(UowOrder.where('Total', '>', 1).orWhere('Total', 0)).groupWhere().where('client_id', 5);

    expect(tablesOf(query, orderPartition)).to.deep.equal([{ table: 'uow_order', kind: 'part', column: 'client_id', values: ['5'] }]);
  });

  it('leaves the group of a populated to-one relation out of the terms of the main table', () => {
    const query = UowOrder.where('client_id', 5).populate('Client', function () {
      this.where('Id', 5).orWhere('Id', 6);
    });

    expect(tablesOf(query, orderPartition)).to.deep.equal([
      { table: 'uow_order', kind: 'part', column: 'client_id', values: ['5'] },
      { table: 'uow_client', kind: 'any' },
    ]);
  });

  // The shape tenancy-orm's confine() gives a select that was compiled (printed, cloned) before its hooks ran.
  it('leaves out the conditions of a populated relation that a later group took in', () => {
    const query = sel(
      UowOrder.query().populate('Client', function () {
        this.where('Id', 5);
      }),
    );
    query.toDB();
    const callers = [...query.Statements];
    query.Statements.length = 0;
    query.where(function () {
      this.Statements.push(...callers);
    });

    expect(tablesOf(query)).to.deep.equal([
      { table: 'uow_order', kind: 'any' },
      { table: 'uow_client', kind: 'any' },
    ]);
  });

  it('reads a root whereOnJoin() condition as a where term, so its OR counts', () => {
    const query = sel(UowOrder.where('client_id', 5)).whereOnJoin(function () {
      this.orWhere('client_id', 6);
    });

    expect(tablesOf(query, orderPartition)).to.deep.equal([{ table: 'uow_order', kind: 'any' }]);
  });

  it('reads any row behind a top-level OR, a negated group or a value without one text', () => {
    const negated = UowOrder.query().whereNot(function () {
      this.where('client_id', 5);
    });

    expect(tablesOf(UowOrder.where('client_id', 5).orWhere('client_id', 6))).to.deep.equal([{ table: 'uow_order', kind: 'any' }]);
    expect(tablesOf(negated)).to.deep.equal([{ table: 'uow_order', kind: 'any' }]);
    expect(tablesOf(UowOrder.where('client_id', '05'))).to.deep.equal([{ table: 'uow_order', kind: 'any' }]);
  });

  it('reads any row for a negated or non-equality condition on the key', () => {
    const any = [{ table: 'uow_order', kind: 'any' }];
    expect(tablesOf(UowOrder.query().whereNotIn('Id', [1]))).to.deep.equal(any);
    expect(tablesOf(UowOrder.query().whereNot('Id', 1))).to.deep.equal(any);
    expect(tablesOf(UowOrder.query().where('Id', '>', 1))).to.deep.equal(any);
    expect(tablesOf(UowOrder.query().where('Id', 'like', '1'))).to.deep.equal(any);
    expect(tablesOf(UowOrder.query().whereNotIn('client_id', [5]), orderPartition)).to.deep.equal(any);
  });

  it('reads a whereExactly() condition as a column of the main table', () => {
    expect(tablesOf(UowClient.query().whereExactly('Name', 'ann'))).to.deep.equal([{ table: 'uow_client', kind: 'any' }]);
  });

  it('reads any row without a where, and the constant conditions of the ORM are not opaque', () => {
    expect(tablesOf(UowOrder.query())).to.deep.equal([{ table: 'uow_order', kind: 'any' }]);
    expect(tablesOf(UowOrder.query().whereIn('Id', []))).to.deep.equal([{ table: 'uow_order', kind: 'any' }]);
    expect(tablesOf(UowOrder.query().where(true))).to.deep.equal([{ table: 'uow_order', kind: 'any' }]);
  });

  it('reads a populated to-one relation as a joined table, its conditions not being terms of the main table', () => {
    const query = UowOrder.query().populate('Client', function () {
      this.where('Id', 5);
    });

    expect(tablesOf(query)).to.deep.equal([
      { table: 'uow_order', kind: 'any' },
      { table: 'uow_client', kind: 'any' },
    ]);
  });

  it('leaves out a populated to-many relation, which runs a select of its own', () => {
    expect(tablesOf(UowClient.where('Id', 1).populate('Orders'))).to.deep.equal([{ table: 'uow_client', kind: 'row', keys: ['1'] }]);
  });

  it('reads any row of a table it reads twice', () => {
    expect(tablesOf(UowNode.where('Id', 1).populate('Parent'))).to.deep.equal([{ table: 'uow_node', kind: 'any' }]);
  });

  it('reads the junction and the target table in the select of a many-to-many populate', () => {
    const order = sel(UowOrder.where('Id', 1).populate('Tags'));
    expect(tablesOf(order)).to.deep.equal([{ table: 'uow_order', kind: 'row', keys: ['1'] }]);

    const relation = order.Relations[0];
    if (!(relation instanceof ManyToManyRelation)) {
      throw new Error('Tags is not a many-to-many relation');
    }
    const join = relation.TableJoinQuery;
    if (!(join instanceof SelectQueryBuilder)) {
      throw new Error('the join query is not a select');
    }

    expect(tablesOf(join)).to.deep.equal([
      { table: 'uow_order_tag', kind: 'any' },
      { table: 'uow_tag', kind: 'any' },
    ]);
  });

  it('has no primary key to read by on a builder without a model', () => {
    const query = db().Connections.get('sqlite')!.select().from('uow_order').where('Id', 1);

    expect(tablesOf(query)).to.deep.equal([{ table: 'uow_order', kind: 'part', column: 'Id', values: ['1'] }]);
  });

  describe('is opaque for', () => {
    const cases: ReadonlyArray<readonly [string, () => object]> = [
      ['a raw where fragment', () => UowOrder.query().where(RawQuery.create('Total > 1'))],
      ['a raw value in a where', () => UowOrder.query().where('Total', '>', RawQuery.create('(SELECT 1)'))],
      [
        'a raw fragment inside a where group',
        () =>
          UowOrder.query().where(function () {
            this.where(RawQuery.create('Total > 1'));
          }),
      ],
      ['a lazy where statement', () => UowOrder.query().where(Lazy.oF(() => undefined))],
      ['an exists sub-select', () => UowOrder.query().whereExist('Items')],
      ['an in sub-select', () => UowOrder.query().whereIn('client_id', UowClient.query().select('Id'))],
      ['a raw join', () => UowOrder.query().innerJoin(RawQuery.create('uow_tag ON 1 = 1'))],
      [
        'a raw fragment in a join condition',
        () =>
          UowOrder.query().leftJoin('Client', function () {
            this.where(RawQuery.create('1 = 2'));
          }),
      ],
      ['a raw column', () => UowOrder.query().select(RawQuery.create('COUNT(*) AS n'))],
      ['a raw group by', () => UowOrder.query().groupBy(RawQuery.create('client_id'))],
      ['a recursive CTE', () => UowNode.query().withRecursive('parent_id', 'Id')],
      ['a populated query relation', () => withRelation(QueryRelation)],
      ['a populated virtual relation', () => withRelation(VirtualRelation)],
      ['a relation class readSet does not know', () => withRelation(CustomRelation)],
      [
        'a statement class readSet does not know',
        () => {
          const query = UowOrder.query();
          query.Statements.push(new CustomStatement());
          return query;
        },
      ],
    ];

    it('a query relation below a populated to-one relation', () => {
      const query = sel(UowOrder.query().populate('Client'));
      const client = query.Relations[0];
      if (!(client instanceof BelongsToRelation)) {
        throw new Error('Client is not a to-one relation');
      }
      client.RelationQuery.Relations.push(query.Container.resolve<IOrmRelation>(QueryRelation, [client.RelationQuery, clientRelation()]));

      expect(readSet(query).opaque).to.eq(true);
    });

    for (const [name, build] of cases) {
      it(name, () => {
        expect(readSet(sel(build())).opaque).to.eq(true);
      });
    }
  });
});
