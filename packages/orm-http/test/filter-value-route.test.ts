/* eslint-disable @typescript-eslint/no-floating-promises */
import 'mocha';
import { expect } from 'chai';
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { BelongsTo, Connection, ICompilerOutput, IWhereBuilder, LikeLiteral, Model, ModelBase, OrmDriver, Primary, SingleRelation } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { InvalidArgument } from '@spinajs/exceptions';
import { ValidationFailed } from '@spinajs/validation';
import '@spinajs/log';

// Declares IModelDescriptor.FilterableColumns and installs `filter()` on SelectQueryBuilder.
import '../src/extension.js';
import '../src/builders.js';
import { Filterable } from '../src/decorators.js';
import { FilterModelRouteArg } from '../src/route-arg.js';
import { IFilterRequest, isFilterGroup } from '../src/interfaces.js';
import { FilterStatics, installFilterStatics } from './filter-statics.js';

class FilterValueRouteConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'error', target: 'Empty' }],
      },
      // The defaults of packages/validation/src/config/validation.ts: a test configuration replaces them wholesale.
      validation: {
        allErrors: true,
        removeAdditional: false,
        useDefaults: true,
        coerceTypes: true,
        messages: false,
        strict: { idPrefixes: ['authn.', 'authz.'] },
      },
      db: {
        // other suites of this package register models no migration creates
        StrictTableCheck: false,
        DefaultConnection: 'sqlite',
        Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: 'orm_migrations' } }],
      },
    };
  }
}

// Created by the suite itself: a global @Migration would run, and leave its tables, in every other suite of the package.
async function createTables(connection: OrmDriver): Promise<void> {
  await connection.schema().createTable('fvr_owner', (table) => {
    table.int('Id').primaryKey().notNull();
    table.int('Rank');
  });
  await connection.schema().createTable('fvr_row', (table) => {
    table.int('Id').primaryKey().notNull();
    table.int('N');
    table.float('F');
    table.string('S', 16);
    // SqliteColumnCompiler declares it `INTEGER UNSIGNED`
    table.int('U').unsigned();
    table.int('OwnerId');
  });

  await connection.insert().into('fvr_owner').values({ Id: 1, Rank: 7 });
  await connection.insert().into('fvr_row').values({ Id: 1, N: 1, F: 1.25, S: '05', U: 10, OwnerId: 1 });
  await connection.insert().into('fvr_row').values({ Id: 2, N: 2, F: 2.5, S: '1e3', U: 20, OwnerId: 1 });
  await connection.insert().into('fvr_row').values({ Id: 3, N: 3, F: 3.75, S: '5', U: 30, OwnerId: 1 });
  await connection.insert().into('fvr_row').values({ Id: 4, N: null, F: null, S: 'a', U: null, OwnerId: 1 });
}

@Connection('sqlite')
@Model('fvr_owner')
export class FvrOwner extends ModelBase {
  @Primary()
  public Id: number;

  @Filterable(['eq', 'gte'])
  public Rank: number;
}

@Connection('sqlite')
@Model('fvr_row')
export class FvrRow extends ModelBase {
  @Primary()
  public Id: number;

  // declared before S, so an integer leaf would be tried first
  @Filterable(['eq', 'neq', 'gte', 'in', 'nin', 'between', 'isnull'])
  public N: number;

  @Filterable(['gte'])
  public F: number;

  @Filterable(['eq', 'in', 'like'])
  public S: string;

  @Filterable(['gte'])
  public U: number;

  public OwnerId: number;

  @BelongsTo(FvrOwner, 'OwnerId')
  @Filterable(FvrOwner)
  public Owner: SingleRelation<FvrOwner>;

  @Filterable(['eq', 'between'], (_operator, value) => function (this: IWhereBuilder<unknown>) {
    this.where('N', '>=', Array.isArray(value) ? value[0] : value);
  })
  public atLeast: number;

  // Shaped like users-http's Role filter: `neq` excludes the listed values, so a missing value excludes nothing.
  @Filterable(['eq', 'neq', 'like', 'isnull'], (operator, value) => {
    excludedCalls.push(`${operator}:${JSON.stringify(value) ?? 'undefined'}`);
    const list = (Array.isArray(value) ? value : [value]).map((v) => String(v));
    return function (this: IWhereBuilder<unknown>) {
      if (operator === 'neq') this.whereNotIn('S', list);
      else if (operator === 'like') this.where('S', 'like', LikeLiteral.contains(String(value)));
      else if (operator === 'isnull') this.whereNull('N');
      else this.whereIn('S', list);
    };
  })
  public Excluded: string;
}

const excludedCalls: string[] = [];

describe('FilterModelRouteArg checks filter values against the operator and the column', function () {
  this.timeout(15000);

  let routeArg: FilterModelRouteArg;
  let rowStatics: FilterStatics<FvrRow>;
  const param = { Name: 'filter', Options: FvrRow, RuntimeType: Object, Type: 'FilterModelRouteArg' } as any;

  before(async () => {
    // migrateTestDatabase() refuses a container in which an earlier suite booted the Orm
    DI.clearCache();
    DI.setESMModuleSupport();
    DI.register(FilterValueRouteConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    await DI.resolve(Configuration);
    for (const b of await DI.resolve(Array.ofType(Bootstrapper))) {
      await b.bootstrap();
    }
    // other suites' migrations are pending otherwise, and the boot guard refuses them
    const { orm } = await migrateTestDatabase();
    await createTables(orm.Connections.get('sqlite')!);
    await orm.reloadTableInfo({ models: [FvrRow, FvrOwner] });

    rowStatics = installFilterStatics(FvrRow);
    installFilterStatics(FvrOwner);

    routeArg = await DI.resolve(FilterModelRouteArg);
  });

  // The cache stays: filters.test.ts resolves the Orm without migrating, and relies on the migrated Orm and disabled
  // boot guard a previous suite leaves cached (dto-relation-resolve.test.ts did, before these suites existed).
  after(() => {
    DI.unregister(FilterValueRouteConfiguration);
  });

  async function extract(filters: object[]): Promise<IFilterRequest> {
    const request = { query: { filter: JSON.stringify({ op: 'and', filters }) }, body: {} };
    const { Args } = await routeArg.extract({ Payload: {} }, [], param, request as any, {} as any, {} as any);
    return Args as IFilterRequest;
  }

  function firstValue(request: IFilterRequest): unknown {
    const [first] = request.filters ?? [];
    return first && !isFilterGroup(first) ? first.Value : undefined;
  }

  /** Ids of the rows a filter request returns, as the route would answer them. */
  async function rows(filters: object[]): Promise<number[]> {
    const request = await extract(filters);
    const found = await rowStatics.query(request.filters, request.op);
    return found.map((r) => r.Id).sort();
  }

  /** The error a filter request is answered with; ValidationFailed and InvalidArgument both answer 400. */
  async function refusal(filters: object[]): Promise<Error> {
    try {
      await rows(filters);
    } catch (err) {
      return err as Error;
    }
    throw new Error(`the filter was accepted: ${JSON.stringify(filters)}`);
  }

  function expect400(err: Error) {
    expect(err instanceof ValidationFailed || err instanceof InvalidArgument, `${err.constructor.name}: ${err.message}`).to.eq(true);
  }

  it('answers 400 for an array where an operator takes one value', async () => {
    expect400(await refusal([{ Column: 'N', Operator: 'eq', Value: [1] }]));
    expect400(await refusal([{ Column: 'S', Operator: 'eq', Value: ['a'] }]));
    expect400(await refusal([{ Column: 'N', Operator: 'gte', Value: [1, 2] }]));
  });

  it('answers 400 for a nested array in a list, 200 with the rows for a flat one', async () => {
    expect400(await refusal([{ Column: 'N', Operator: 'in', Value: [[1]] }]));
    expect(await rows([{ Column: 'N', Operator: 'in', Value: [1, 2] }])).to.deep.equal([1, 2]);
  });

  it('answers 400 for a pair that does not hold two values', async () => {
    expect400(await refusal([{ Column: 'N', Operator: 'between', Value: [1] }]));
    expect400(await refusal([{ Column: 'N', Operator: 'between', Value: [1, 2, 3] }]));
  });

  it('accepts a pair of two values of the column type', async () => {
    const request = await extract([{ Column: 'N', Operator: 'between', Value: ['1', 2] }]);
    expect(firstValue(request)).to.deep.equal([1, 2]);
  });

  it('answers 400 for a value that is no number for an integer column, coerces a numeric string', async () => {
    expect400(await refusal([{ Column: 'N', Operator: 'gte', Value: 'abc' }]));
    expect(await rows([{ Column: 'N', Operator: 'gte', Value: '3' }])).to.deep.equal([3]);
  });

  it('accepts a fraction for a float column', async () => {
    expect(await rows([{ Column: 'F', Operator: 'gte', Value: 1.5 }])).to.deep.equal([2, 3]);
  });

  it('accepts a valueless operator without a value', async () => {
    expect(await rows([{ Column: 'N', Operator: 'isnull' }])).to.deep.equal([4]);
  });

  it('matches a string column with the value as sent, though an integer column is declared first', async () => {
    expect(await rows([{ Column: 'S', Operator: 'eq', Value: '05' }])).to.deep.equal([1]);
    expect(await rows([{ Column: 'S', Operator: 'eq', Value: '1e3' }])).to.deep.equal([2]);
    expect(await rows([{ Column: 'S', Operator: 'in', Value: ['05', '1e3'] }])).to.deep.equal([1, 2]);
  });

  it('types a column copied from a related model by that model', async () => {
    expect400(await refusal([{ Column: 'Owner.Rank', Operator: 'gte', Value: 'abc' }]));
    expect400(await refusal([{ Column: 'Owner.Rank', Operator: 'eq', Value: [7] }]));
    const request = await extract([{ Column: 'Owner.Rank', Operator: 'gte', Value: '7' }]);
    expect(firstValue(request)).to.eq(7);
  });

  it('leaves the value shape to a custom query function', async () => {
    expect(await rows([{ Column: 'atLeast', Operator: 'eq', Value: 2 }])).to.deep.equal([2, 3]);
    expect(await rows([{ Column: 'atLeast', Operator: 'between', Value: [3] }])).to.deep.equal([3]);
  });

  it('answers 400 for a custom query column without a value, which would list every row for neq', async () => {
    excludedCalls.length = 0;
    let found: number[] | undefined;
    try {
      found = await rows([{ Column: 'Excluded', Operator: 'neq' }]);
    } catch (err) {
      expect400(err as Error);
    }

    expect(found, 'rows of a neq filter without a value').to.eq(undefined);
    expect(excludedCalls).to.deep.equal([]);
  });

  it('refuses like on a custom query column without a value instead of searching for the text undefined', () => {
    let bindings: unknown;
    try {
      bindings = (rowStatics.query([{ Column: 'Excluded', Operator: 'like' } as never]).toDB() as ICompilerOutput).bindings;
    } catch (err) {
      expect(err).to.be.instanceOf(InvalidArgument);
    }

    expect(bindings, 'bindings of a like filter without a value').to.eq(undefined);
  });

  it('answers 400 for a custom query column without a value, before its query function runs', async () => {
    for (const [column, operator] of [
      ['Excluded', 'neq'],
      ['Excluded', 'like'],
      ['Excluded', 'eq'],
      ['atLeast', 'eq'],
    ]) {
      excludedCalls.length = 0;
      const err = await refusal([{ Column: column, Operator: operator }]);

      expect(err, `${column} ${operator}`).to.be.instanceOf(InvalidArgument);
      expect(err.message).to.eq(`Operator '${operator}' for column '${column}' requires a value, got: undefined`);
      expect(excludedCalls).to.deep.equal([]);
    }
  });

  it('refuses a custom query column without a value in filter() called from code, before its query function runs', () => {
    excludedCalls.length = 0;

    expect(() => rowStatics.query([{ Column: 'Excluded', Operator: 'neq' } as never])).to.throw(InvalidArgument, /requires a value/);
    expect(excludedCalls).to.deep.equal([]);
  });

  it('refuses an explicit undefined Value of a custom query column in filter() called from code', () => {
    excludedCalls.length = 0;

    expect(() => rowStatics.query([{ Column: 'Excluded', Operator: 'neq', Value: undefined }])).to.throw(InvalidArgument, /requires a value/);
    expect(excludedCalls).to.deep.equal([]);
  });

  it('hands a custom query column its value, null and an empty string included', async () => {
    excludedCalls.length = 0;

    expect(await rows([{ Column: 'Excluded', Operator: 'neq', Value: 'a' }])).to.deep.equal([1, 2, 3]);
    expect(await rows([{ Column: 'Excluded', Operator: 'eq', Value: '05' }])).to.deep.equal([1]);
    expect(await rows([{ Column: 'Excluded', Operator: 'like', Value: 'e' }])).to.deep.equal([2]);
    await rows([{ Column: 'Excluded', Operator: 'eq', Value: null }]);
    await rows([{ Column: 'Excluded', Operator: 'neq', Value: '' }]);
    expect(excludedCalls).to.deep.equal(['neq:"a"', 'eq:"05"', 'like:"e"', 'eq:null', 'neq:""']);
  });

  it('runs a valueless operator of a custom query column without a value', async () => {
    excludedCalls.length = 0;

    expect(await rows([{ Column: 'Excluded', Operator: 'isnull' }])).to.deep.equal([4]);
    expect(excludedCalls).to.deep.equal(['isnull:undefined']);
  });

  it('still answers 400 for an unknown column and a disallowed operator', async () => {
    expect400(await refusal([{ Column: 'Secret', Operator: 'eq', Value: 1 }]));
    expect400(await refusal([{ Column: 'F', Operator: 'eq', Value: 1 }]));
  });

  it('refuses an array for a single-value operator in filter() called from code, without the route argument', () => {
    expect(() => rowStatics.query([{ Column: 'N', Operator: 'eq', Value: [1] }])).to.throw(InvalidArgument, /single value/);
    expect(() => rowStatics.query([{ Column: 'N', Operator: 'gte', Value: [1, 2] }])).to.throw(InvalidArgument, /single value/);
  });

  it('types an unsigned integer column as an integer', async () => {
    expect400(await refusal([{ Column: 'U', Operator: 'gte', Value: 'abc' }]));
    expect(await rows([{ Column: 'U', Operator: 'gte', Value: '20' }])).to.deep.equal([2, 3]);
  });

  it('answers 400 for a null value, which coercion would turn into 0', async () => {
    expect400(await refusal([{ Column: 'N', Operator: 'eq', Value: null }]));
    expect400(await refusal([{ Column: 'N', Operator: 'gte', Value: null }]));
    expect400(await refusal([{ Column: 'N', Operator: 'in', Value: [1, null] }]));
    expect400(await refusal([{ Column: 'N', Operator: 'between', Value: [null, 2] }]));
  });

  it('answers 400 for a nin list holding null, which NOT IN would turn into no rows', async () => {
    expect400(await refusal([{ Column: 'N', Operator: 'nin', Value: [1, null] }]));
    expect(await rows([{ Column: 'N', Operator: 'nin', Value: [1] }])).to.deep.equal([2, 3]);
  });

  it('refuses a nin list holding null or undefined in filter() called from code with InvalidArgument', () => {
    for (const value of [[1, null], [1, undefined]]) {
      expect(() => rowStatics.query([{ Column: 'N', Operator: 'nin', Value: value }]), JSON.stringify(value)).to.throw(InvalidArgument, /whereNotIn\(\) cannot exclude null or undefined/);
    }
  });

  // 3.0.29 behaviour from code: `where(col, '=', null)` compiles to IS NULL, `!=` to IS NOT NULL
  it('keeps eq null and neq null as IS NULL and IS NOT NULL in filter() called from code', async () => {
    const isNull = await rowStatics.query([{ Column: 'N', Operator: 'eq', Value: null }]);
    const notNull = await rowStatics.query([{ Column: 'N', Operator: 'neq', Value: null }]);

    expect(isNull.map((r) => r.Id).sort()).to.deep.equal([4]);
    expect(notNull.map((r) => r.Id).sort()).to.deep.equal([1, 2, 3]);
  });

  it('refuses null for an ordering operator in filter() called from code, as the where builder did in 3.0.29', () => {
    expect(() => rowStatics.query([{ Column: 'N', Operator: 'gte', Value: null }])).to.throw(InvalidArgument, /cannot be used with null/);
  });

  it('still refuses an undefined value in filter() called from code', () => {
    expect(() => rowStatics.query([{ Column: 'N', Operator: 'eq', Value: undefined }])).to.throw(InvalidArgument, /requires a value/);
  });

  it('refuses like on a plain column without a value in filter() called from code instead of searching for the text undefined', () => {
    for (const entry of [{ Column: 'S', Operator: 'like' }, { Column: 'S', Operator: 'like', Value: undefined }]) {
      let bindings: unknown;
      try {
        bindings = (rowStatics.query([entry as never]).toDB() as ICompilerOutput).bindings;
      } catch (err) {
        expect(err).to.be.instanceOf(InvalidArgument);
        expect((err as Error).message).to.eq(`Operator 'like' for column 'S' requires a value, got: undefined`);
      }

      expect(bindings, 'bindings of a like filter without a value').to.eq(undefined);
    }
  });

  it('refuses like with a null value in filter() called from code instead of searching for the text null', () => {
    let bindings: unknown;
    try {
      bindings = (rowStatics.query([{ Column: 'S', Operator: 'like', Value: null }]).toDB() as ICompilerOutput).bindings;
    } catch (err) {
      expect(err).to.be.instanceOf(InvalidArgument);
    }

    expect(bindings, 'bindings of a like filter with null').to.eq(undefined);
  });

  it('refuses in on a plain column without a value or with null in filter() called from code with InvalidArgument, not a TypeError', () => {
    expect(() => rowStatics.query([{ Column: 'N', Operator: 'in' } as never])).to.throw(InvalidArgument, `Operator 'in' for column 'N' requires a value, got: undefined`);
    expect(() => rowStatics.query([{ Column: 'N', Operator: 'in', Value: null }])).to.throw(InvalidArgument);
  });

  it('refuses a missing value of any value-taking operator of a plain column with the message of a custom column', () => {
    expect(() => rowStatics.query([{ Column: 'N', Operator: 'between' } as never])).to.throw(InvalidArgument, `Operator 'between' for column 'N' requires a value, got: undefined`);
  });

  it('keeps an empty string, real values and a valueless operator of a plain column in filter() called from code', async () => {
    expect((rowStatics.query([{ Column: 'S', Operator: 'eq', Value: '' }]).toDB() as ICompilerOutput).bindings).to.deep.equal(['']);
    expect((await rowStatics.query([{ Column: 'S', Operator: 'like', Value: 'e' }])).map((r) => r.Id)).to.deep.equal([2]);
    expect((await rowStatics.query([{ Column: 'N', Operator: 'in', Value: [1, 2] }])).map((r) => r.Id).sort()).to.deep.equal([1, 2]);
    expect((await rowStatics.query([{ Column: 'N', Operator: 'isnull' } as never])).map((r) => r.Id)).to.deep.equal([4]);
  });

  it('answers 400 for eq null and neq null over the route argument', async () => {
    expect400(await refusal([{ Column: 'N', Operator: 'eq', Value: null }]));
    expect400(await refusal([{ Column: 'N', Operator: 'neq', Value: null }]));
    expect400(await refusal([{ Column: 'S', Operator: 'eq', Value: null }]));
  });

  // The text schema coerces null to "", which the builder refuses as an empty pattern.
  it('answers 400 for like null over the route argument', async () => {
    const err = await refusal([{ Column: 'S', Operator: 'like', Value: null }]);
    expect400(err);
    expect(err.message).to.match(/requires a non-empty string/);
  });
});

describe('FilterModelRouteArg with an inline column list', () => {
  // Prototype-only: extract() hands the schema to tryHydrateParam, which is replaced to capture it.
  const self = Object.create(FilterModelRouteArg.prototype) as FilterModelRouteArg;
  const schemas: unknown[] = [];
  Object.defineProperty(self, 'tryHydrateParam', {
    value: async (_arg: unknown, routeParameter: { Schema: unknown }) => {
      schemas.push(routeParameter.Schema);
    },
  });

  async function schemaFor(columns: object[]): Promise<unknown> {
    await self.extract({ Payload: {} }, [], { Name: 'filter', Options: columns } as any, { query: {}, body: {} } as any, {} as any, {} as any);
    return schemas[schemas.length - 1];
  }

  it('builds the schema once per list, so the validator compiles it once', async () => {
    const list = [{ column: 'Name', operators: ['eq'] }];

    expect(await schemaFor(list)).to.equal(await schemaFor(list));
    expect(await schemaFor([{ column: 'Name', operators: ['eq'] }])).to.not.equal(await schemaFor(list));
  });
});
