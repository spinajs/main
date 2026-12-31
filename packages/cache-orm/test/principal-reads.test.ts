import 'mocha';
import { expect } from 'chai';
import { RawQuery, SelectQueryBuilder } from '@spinajs/orm';
import type { DescribedRead, IQueryStatement, PrincipalRead } from '@spinajs/orm';
import { combinedReads } from '../src/principal-reads.js';
import type { TestApp } from '@spinajs/testing';
import { bootFixture, CoClient, CoOrder } from './fixture.js';

/** A model's static query is typed by its interface; the tests read members only the class has. */
function sel<Q extends object>(query: Q): Q & SelectQueryBuilder {
  if (!(query instanceof SelectQueryBuilder)) {
    throw new Error('not a select builder');
  }

  return query;
}

const read = (key: string, statements: readonly IQueryStatement[] = [], ttlMs = 1000): DescribedRead => ({ kind: 'read', key, tags: [`t:${key}`], ttlMs, statements });

/** The last statement added: the filter a source appended. */
function lastStatement(query: SelectQueryBuilder): IQueryStatement {
  const statement = query.Statements.at(-1);
  if (statement === undefined) {
    throw new Error('no statement');
  }

  return statement;
}

/** A sub-query of client ids, scoped as a source would leave it after its before hook. */
function clientsOf(scopes: readonly string[], reads?: Record<string, PrincipalRead>): SelectQueryBuilder {
  const inner = sel(CoClient.query());
  inner.select('Id');
  inner.Context.principalScopes = scopes;
  if (reads !== undefined) {
    inner.Context.principalReads = reads;
  }

  return inner;
}

describe('principal reads', function () {
  this.timeout(30000);

  let app: TestApp;

  beforeEach(async () => {
    app = await bootFixture();
  });

  afterEach(() => app.dispose());

  it('a read set leaves out the statements a source described', () => {
    const query = sel(CoOrder.query()).where('client_id', 1);
    query.where(RawQuery.create('Total > ?', [0]));
    const filter = lastStatement(query);

    expect(query.readSet().opaque).to.eq(true);
    expect(query.readSet({ ignore: [filter], partitions: () => ['client_id'] })).to.deep.equal({ tables: [{ table: 'co_order', kind: 'part', column: 'client_id', values: ['1'] }], opaque: false });
  });

  it('a statement that embeds no select keeps its own reads as they are', () => {
    const query = sel(CoOrder.query());
    query.Context.principalScopes = ['authz'];
    query.Context.principalReads = { authz: read('alice') };

    expect(combinedReads(query)).to.deep.equal({ authz: read('alice') });
  });

  it('a statement takes over the read of a select it embeds: both keys, both tags, the shorter ttl, its own statements', async () => {
    const outer = sel(CoOrder.query()).whereIn('client_id', clientsOf(['authz'], { authz: read('inner', [], 500) }));
    outer.where(RawQuery.create('Total > ?', [0]));
    const own = lastStatement(outer);
    outer.Context.principalScopes = ['authz'];
    outer.Context.principalReads = { authz: read('outer', [own]) };
    await outer;

    expect(combinedReads(outer)).to.deep.equal({ authz: { kind: 'read', key: JSON.stringify(['outer', 'inner']), tags: ['t:outer', 't:inner'], ttlMs: 500, statements: [own] } });
  });

  it('a source only an embedded select names comes with no statements of the statement', async () => {
    const outer = sel(CoOrder.query()).whereIn('client_id', clientsOf(['rules'], { rules: read('inner') }));
    await outer;

    expect(outer.Context.principalScopes).to.deep.equal(['rules']);
    expect(combinedReads(outer)).to.deep.equal({ rules: { kind: 'read', key: JSON.stringify(['inner']), tags: ['t:inner'], ttlMs: 1000, statements: [] } });
  });

  it('an embedded select without a read leaves the source undescribed; a refusal wins over an uncached run', async () => {
    const silent = sel(CoOrder.query()).whereIn('client_id', clientsOf(['authz']));
    silent.Context.principalScopes = ['authz'];
    silent.Context.principalReads = { authz: read('outer') };
    await silent;

    const mixed = sel(CoOrder.query())
      .whereIn('client_id', clientsOf(['authz'], { authz: { kind: 'uncached', reason: 'this run' } }))
      .whereIn('client_id', clientsOf(['authz'], { authz: { kind: 'refused', reason: 'never' } }));
    await mixed;

    expect(combinedReads(silent)).to.equal(undefined);
    expect(combinedReads(mixed)).to.deep.equal({ authz: { kind: 'refused', reason: 'never' } });
  });

  // The ORM merges the sub-queries' scopes only when the statement runs; these tests set the outer scope themselves and
  // read before compiling, so a pending to-one populate is still pending.
  describe('finds an embedded select wherever the statement holds it', () => {
    const scopedOuter = <Q extends SelectQueryBuilder>(outer: Q): Q => {
      outer.Context.principalScopes = ['authz'];
      outer.Context.principalReads = { authz: read('outer') };
      return outer;
    };
    const both = { authz: { kind: 'read', key: JSON.stringify(['outer', 'inner']), tags: ['t:outer', 't:inner'], ttlMs: 1000, statements: [] } };
    const inner = (): SelectQueryBuilder => clientsOf(['authz'], { authz: read('inner') });

    it('inside a where group, where restrict() moves the caller conditions', () => {
      const sub = inner();
      const outer = scopedOuter(sel(CoOrder.query()));
      outer.where(function () {
        this.whereIn('client_id', sub);
      });

      expect(combinedReads(outer)).to.deep.equal(both);
    });

    it('in a condition column', () => {
      const sub = inner();
      const outer = scopedOuter(sel(sel(CoOrder.query()).select('*')).selectCondition('Linked', function () {
        this.whereIn('client_id', sub);
      }));

      expect(combinedReads(outer)).to.deep.equal(both);
    });

    it("in a join's ON conditions", () => {
      const sub = inner();
      const outer = scopedOuter(sel(CoOrder.query()).leftJoin('Client', function () {
        this.whereIn('Id', sub);
      }));

      expect(combinedReads(outer)).to.deep.equal(both);
    });

    it('in a to-one populate that has not compiled into the statement yet', () => {
      const sub = inner();
      const outer = scopedOuter(
        sel(
          sel(CoOrder.query()).populate('Client', function () {
            this.whereIn('Id', sub);
          }),
        ),
      );

      expect(outer.Relations[0].pendingQuery?.()).to.not.equal(undefined);
      expect(combinedReads(outer)).to.deep.equal(both);
    });

    it('but not the read of a select another source scoped', () => {
      const outer = scopedOuter(sel(CoOrder.query()).whereIn('client_id', clientsOf(['rules'], { rules: read('rules') })));

      expect(combinedReads(outer)).to.deep.equal({ authz: read('outer') });
    });
  });

  it('reaches a select embedded two levels down', async () => {
    const middle = sel(CoClient.query());
    middle.select('Id');
    middle.whereIn('Id', clientsOf(['authz'], { authz: read('deep') }));
    const outer = sel(CoOrder.query()).whereIn('client_id', middle);
    await outer;

    expect(outer.Context.principalScopes).to.deep.equal(['authz']);
    expect(combinedReads(outer)?.authz).to.deep.include({ kind: 'read', tags: ['t:deep'], ttlMs: 1000, statements: [] });
  });
});
