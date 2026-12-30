import 'mocha';
import { expect } from 'chai';
import { Container, Inject, NewInstance } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { Lazy } from '@spinajs/util';
import { BelongsToRelation, extractModelDescriptor, ManyToManyRelation, OrmRelation, QueryRelation, QueryStatement, RawQuery, SelectQueryBuilder, VirtualRelation } from '@spinajs/orm';
import type { IOrmRelation, IQueryStatement, IQueryStatementResult, IRelationDescriptor } from '@spinajs/orm';
import type { ReadSet, ReadSetOptions } from '../src/index.js';
import type { TestApp } from '@spinajs/testing';
import { bootFixture, CoClient, CoNode, CoOrder, fixtureDriver } from './fixture.js';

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

const orderPartition: ReadSetOptions = { partitions: (table) => (table === 'co_order' ? ['client_id'] : undefined) };

function clientRelation(): IRelationDescriptor {
  const relation = extractModelDescriptor(CoOrder)?.Relations.get('Client');
  if (!relation) {
    throw new Error('CoOrder has no Client relation');
  }

  return relation;
}

/** A model's static query is typed by its interface; some tests read members only the class has. */
function sel<Q extends object>(query: Q): Q & SelectQueryBuilder {
  if (!(query instanceof SelectQueryBuilder)) {
    throw new Error('not a select builder');
  }

  return query;
}

function withRelation(relation: Class<IOrmRelation>): object {
  const query = CoOrder.query();
  query.Relations.push(query.Container.resolve<IOrmRelation>(relation, [query, clientRelation()]));
  return query;
}

function tablesOf(query: object, options?: ReadSetOptions): ReadSet['tables'] {
  const read = sel(query).readSet(options);
  expect(read.opaque).to.eq(false);
  return read.tables;
}

describe('readSet', function () {
  let app: TestApp;

  beforeEach(async () => {
    app = await bootFixture();
  });

  afterEach(() => app.dispose());

  it('leaves out the statements named by ignore', () => {
    const query = sel(CoOrder.query()).where('client_id', 1);
    query.where(RawQuery.create('Total > ?', [0]));

    expect(query.readSet().opaque).to.eq(true);
    expect(tablesOf(query, { ...orderPartition, ignore: query.Statements.slice(-1) })).to.deep.equal([{ table: 'co_order', kind: 'part', column: 'client_id', values: ['1'] }]);
  });

  it('reads one row for a lookup by primary key', () => {
    expect(tablesOf(CoOrder.where('Id', 1))).to.deep.equal([{ table: 'co_order', kind: 'row', keys: ['1'] }]);
  });

  it('reads the rows of a primary key list, once each', () => {
    expect(tablesOf(CoOrder.query().whereIn('Id', [2, 1, 2]))).to.deep.equal([{ table: 'co_order', kind: 'row', keys: ['2', '1'] }]);
  });

  it('prefers the primary key to a partition term', () => {
    expect(tablesOf(CoOrder.where('client_id', 5).where('Id', 1), orderPartition)).to.deep.equal([{ table: 'co_order', kind: 'row', keys: ['1'] }]);
  });

  it('reads a partition for an equality term', () => {
    expect(tablesOf(CoOrder.where('client_id', 5))).to.deep.equal([{ table: 'co_order', kind: 'part', column: 'client_id', values: ['5'] }]);
  });

  it('reads several partitions for an IN term', () => {
    expect(tablesOf(CoOrder.query().whereIn('client_id', [5, 6]).where('Total', '>', 10))).to.deep.equal([{ table: 'co_order', kind: 'part', column: 'client_id', values: ['5', '6'] }]);
  });

  it('takes the first term on a column the partitions option allows', () => {
    const query = () => CoOrder.where('Total', 10).where('client_id', 5);

    expect(tablesOf(query())).to.deep.equal([{ table: 'co_order', kind: 'part', column: 'Total', values: ['10'] }]);
    expect(tablesOf(query(), orderPartition)).to.deep.equal([{ table: 'co_order', kind: 'part', column: 'client_id', values: ['5'] }]);
  });

  it('counts a term inside a group of AND terms', () => {
    const query = CoOrder.query()
      .where(function () {
        this.where('client_id', 5);
      })
      .where('Total', '>', 1);

    expect(tablesOf(query, orderPartition)).to.deep.equal([{ table: 'co_order', kind: 'part', column: 'client_id', values: ['5'] }]);
  });

  it('keeps a partition term beside the one group a tenant filter makes of the caller conditions', () => {
    const query = sel(CoOrder.where('Total', '>', 1).orWhere('Total', 0)).groupWhere().where('client_id', 5);

    expect(tablesOf(query, orderPartition)).to.deep.equal([{ table: 'co_order', kind: 'part', column: 'client_id', values: ['5'] }]);
  });

  it('leaves the group of a populated to-one relation out of the terms of the main table', () => {
    const query = CoOrder.where('client_id', 5).populate('Client', function () {
      this.where('Id', 5).orWhere('Id', 6);
    });

    expect(tablesOf(query, orderPartition)).to.deep.equal([
      { table: 'co_order', kind: 'part', column: 'client_id', values: ['5'] },
      { table: 'co_client', kind: 'any' },
    ]);
  });

  // The shape tenancy-orm's confine() gives a select that was compiled (printed, cloned) before its hooks ran.
  it('leaves out the conditions of a populated relation that a later group took in', () => {
    const query = sel(
      CoOrder.query().populate('Client', function () {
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
      { table: 'co_order', kind: 'any' },
      { table: 'co_client', kind: 'any' },
    ]);
  });

  it('reads a root whereOnJoin() condition as a where term, so its OR counts', () => {
    const query = sel(CoOrder.where('client_id', 5)).whereOnJoin(function () {
      this.orWhere('client_id', 6);
    });

    expect(tablesOf(query, orderPartition)).to.deep.equal([{ table: 'co_order', kind: 'any' }]);
  });

  it('reads any row behind a top-level OR, a negated group or a value without one text', () => {
    const negated = CoOrder.query().whereNot(function () {
      this.where('client_id', 5);
    });

    expect(tablesOf(CoOrder.where('client_id', 5).orWhere('client_id', 6))).to.deep.equal([{ table: 'co_order', kind: 'any' }]);
    expect(tablesOf(negated)).to.deep.equal([{ table: 'co_order', kind: 'any' }]);
    expect(tablesOf(CoOrder.where('client_id', '05'))).to.deep.equal([{ table: 'co_order', kind: 'any' }]);
  });

  it('reads any row for a negated or non-equality condition on the key', () => {
    const any = [{ table: 'co_order', kind: 'any' }];
    expect(tablesOf(CoOrder.query().whereNotIn('Id', [1]))).to.deep.equal(any);
    expect(tablesOf(CoOrder.query().whereNot('Id', 1))).to.deep.equal(any);
    expect(tablesOf(CoOrder.query().where('Id', '>', 1))).to.deep.equal(any);
    expect(tablesOf(CoOrder.query().where('Id', 'like', '1'))).to.deep.equal(any);
    expect(tablesOf(CoOrder.query().whereNotIn('client_id', [5]), orderPartition)).to.deep.equal(any);
  });

  it('reads a whereExactly() condition as a column of the main table', () => {
    expect(tablesOf(CoClient.query().whereExactly('Name', 'ann'))).to.deep.equal([{ table: 'co_client', kind: 'any' }]);
  });

  it('reads any row without a where, and the constant conditions of the ORM are not opaque', () => {
    expect(tablesOf(CoOrder.query())).to.deep.equal([{ table: 'co_order', kind: 'any' }]);
    expect(tablesOf(CoOrder.query().whereIn('Id', []))).to.deep.equal([{ table: 'co_order', kind: 'any' }]);
    expect(tablesOf(CoOrder.query().where(true))).to.deep.equal([{ table: 'co_order', kind: 'any' }]);
  });

  it('reads a populated to-one relation as a joined table, its conditions not being terms of the main table', () => {
    const query = CoOrder.query().populate('Client', function () {
      this.where('Id', 5);
    });

    expect(tablesOf(query)).to.deep.equal([
      { table: 'co_order', kind: 'any' },
      { table: 'co_client', kind: 'any' },
    ]);
  });

  it('leaves out a populated to-many relation, which runs a select of its own', () => {
    expect(tablesOf(CoClient.where('Id', 1).populate('Orders'))).to.deep.equal([{ table: 'co_client', kind: 'row', keys: ['1'] }]);
  });

  it('reads any row of a table it reads twice', () => {
    expect(tablesOf(CoNode.where('Id', 1).populate('Parent'))).to.deep.equal([{ table: 'co_node', kind: 'any' }]);
  });

  it('reads the junction and the target table in the select of a many-to-many populate', () => {
    const order = sel(CoOrder.where('Id', 1).populate('Tags'));
    expect(tablesOf(order)).to.deep.equal([{ table: 'co_order', kind: 'row', keys: ['1'] }]);

    const relation = order.Relations[0];
    if (!(relation instanceof ManyToManyRelation)) {
      throw new Error('Tags is not a many-to-many relation');
    }
    const join = relation.TableJoinQuery;
    if (!(join instanceof SelectQueryBuilder)) {
      throw new Error('the join query is not a select');
    }

    expect(tablesOf(join)).to.deep.equal([
      { table: 'co_order_tag', kind: 'any' },
      { table: 'co_tag', kind: 'any' },
    ]);
  });

  it('has no primary key to read by on a builder without a model', () => {
    const query = fixtureDriver().select().from('co_order').where('Id', 1);

    expect(tablesOf(query)).to.deep.equal([{ table: 'co_order', kind: 'part', column: 'Id', values: ['1'] }]);
  });

  describe('is opaque for', () => {
    const cases: ReadonlyArray<readonly [string, () => object]> = [
      ['a raw where fragment', () => CoOrder.query().where(RawQuery.create('Total > 1'))],
      ['a raw value in a where', () => CoOrder.query().where('Total', '>', RawQuery.create('(SELECT 1)'))],
      [
        'a raw fragment inside a where group',
        () =>
          CoOrder.query().where(function () {
            this.where(RawQuery.create('Total > 1'));
          }),
      ],
      ['a lazy where statement', () => CoOrder.query().where(Lazy.oF(() => undefined))],
      ['an exists sub-select', () => CoOrder.query().whereExist('Items')],
      ['an in sub-select', () => CoOrder.query().whereIn('client_id', CoClient.query().select('Id'))],
      ['a raw join', () => CoOrder.query().innerJoin(RawQuery.create('co_tag ON 1 = 1'))],
      [
        'a raw fragment in a join condition',
        () =>
          CoOrder.query().leftJoin('Client', function () {
            this.where(RawQuery.create('1 = 2'));
          }),
      ],
      ['a raw column', () => CoOrder.query().select(RawQuery.create('COUNT(*) AS n'))],
      ['a raw group by', () => CoOrder.query().groupBy(RawQuery.create('client_id'))],
      ['a recursive CTE', () => CoNode.query().withRecursive('parent_id', 'Id')],
      ['a populated query relation', () => withRelation(QueryRelation)],
      ['a populated virtual relation', () => withRelation(VirtualRelation)],
      ['a relation class readSet does not know', () => withRelation(CustomRelation)],
      [
        'a statement class readSet does not know',
        () => {
          const query = CoOrder.query();
          query.Statements.push(new CustomStatement());
          return query;
        },
      ],
    ];

    it('a query relation below a populated to-one relation', () => {
      const query = sel(CoOrder.query().populate('Client'));
      const client = query.Relations[0];
      if (!(client instanceof BelongsToRelation)) {
        throw new Error('Client is not a to-one relation');
      }
      client.RelationQuery.Relations.push(query.Container.resolve<IOrmRelation>(QueryRelation, [client.RelationQuery, clientRelation()]));

      expect(query.readSet().opaque).to.eq(true);
    });

    for (const [name, build] of cases) {
      it(name, () => {
        expect(sel(build()).readSet().opaque).to.eq(true);
      });
    }
  });
});
