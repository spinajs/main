/* eslint-disable @typescript-eslint/no-floating-promises */
/**
 * Regression guard for I1 / B2 — the per-statement WHERE connector landed in `00a81987f`.
 *
 * `.where(a).orWhere(b).where(c)` used to compile to `a OR b OR c`, because a single
 * builder-level `_boolean` flag was applied to every statement in scope and the LAST call
 * won retroactively. It now compiles to `a OR b AND c`: each statement carries the connector
 * it was pushed with.
 *
 * `@spinajs/orm-http` is the heaviest consumer of the WHERE surface — it translates request
 * DTOs straight into filter chains — so this file pins the SQL its translation produces.
 *
 * NOTE: this suite deliberately boots ONLY the ORM, not the HTTP server. `orm-http.test.ts`
 * cannot bootstrap in this worktree (its `before all` dies resolving `fsService` /
 * `__file_provider_instance__`), and that failure is unrelated to the WHERE connector.
 * Testing the filter translation through a real SQLite compiler needs none of the HTTP stack.
 */
import AjvModule from 'ajv';
import { expect } from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { Orm, ModelBase, Model, Connection, Primary, SelectQueryBuilder, BelongsTo, HasMany, Relation, SingleRelation, ICompilerOutput, ISelectQueryBuilder, LikeLiteral } from '@spinajs/orm';
import { InvalidArgument } from '@spinajs/exceptions';

// Registers the `orm-driver-sqlite` driver in DI.
import '@spinajs/orm-sqlite';
// Declares IModelDescriptor.FilterableColumns; decorators.ts does not import it itself.
import '../src/extension.js';
import { Filterable } from '../src/decorators.js';
import { FilterableLogicalOperators, IColumnFilter, IFilter, IFilterEntry } from '../src/interfaces.js';

// Installs the `filter()` extension onto SelectQueryBuilder.prototype.
import '../src/builders.js';
import { filterSchemaFor, MODEL_STATIC_MIXINS } from '../src/model.js';

@Connection('sqlite')
@Model('filter_regression_author')
class FilterRegressionAuthor extends ModelBase {
  @Primary()
  public Id: number;

  @Filterable(['eq', 'like'])
  public Name: string;

  @HasMany('FilterRegressionBook', { foreignKey: 'author_id', primaryKey: 'Id' })
  public Books: Relation<FilterRegressionBook, FilterRegressionAuthor>;
}

@Connection('sqlite')
@Model('filter_regression')
class FilterRegressionModel extends ModelBase {
  @Primary()
  public Id: number;

  @Filterable(['eq', 'gt', 'lt', 'like'])
  public Age: number;

  @Filterable(['eq'])
  public Active: boolean;

  @Filterable(['eq'])
  public Role: string;

  @Filterable(['isnull', 'notnull'])
  public ClosedAt: string;

  @Filterable(['like'], (_operator, value) => function (this: any) {
    this.where('Role', 'like', `%${value}%`);
  })
  public search: string;

  @Filterable(['gt'], null, true)
  public Total: number;

  // Declared for the belongs-to EXISTS of a relation column under `or`, which writes `author_id IS NOT NULL`.
  @Filterable(['eq'])
  public author_id: number;

  @BelongsTo(FilterRegressionAuthor)
  @Filterable(FilterRegressionAuthor)
  public Author: SingleRelation<FilterRegressionAuthor>;
}

// The belongs-to EXISTS writes `<fk> IS NOT NULL`, and with no table a where condition knows only the columns a decorator declares.
@Connection('sqlite')
@Model('filter_regression_book')
class FilterRegressionBook extends ModelBase {
  @Primary()
  public Id: number;

  @Filterable(['gt'])
  public Age: number;

  @Filterable(['eq'])
  public author_id: number;

  @BelongsTo(FilterRegressionAuthor)
  public Author: SingleRelation<FilterRegressionAuthor>;
}

export class FilterTestConfiguration extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): IConfigLike {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'ConsoleTarget' }],
        rules: [{ name: '*', level: 'error', target: 'Empty' }],
      },
      db: {
        // The Orm boots only to compile queries; no table is created.
        StrictTableCheck: false,
        DefaultConnection: 'sqlite',
        Connections: [
          {
            Driver: 'orm-driver-sqlite',
            Filename: ':memory:',
            Name: 'sqlite',
            Migration: { Table: 'orm_migrations' },
          },
        ],
      },
    };
  }
}

function q(): SelectQueryBuilder<any> {
  return FilterRegressionModel.query() as unknown as SelectQueryBuilder<any>;
}

function compiledFilter(filters: IFilter[], op: FilterableLogicalOperators): ICompilerOutput {
  return (FilterRegressionModel.query() as ISelectQueryBuilder<unknown>).filter(filters, op).toDB() as ICompilerOutput;
}

function f(Column: string, Operator: any, Value?: any): IFilter {
  return { Column, Operator, Value } as IFilter;
}

describe('orm-http filter translation vs the per-statement connector (I1/B2)', () => {
  before(async () => {
    DI.register(FilterTestConfiguration).as(Configuration);
    await DI.resolve(Orm);

    // `@spinajs/orm-http`'s bootstrapper installs these onto every loaded model; do the same
    // for the local fixture so `filter()` resolves its filterable columns exactly as in prod.
    for (const mixin in MODEL_STATIC_MIXINS) {
      (FilterRegressionModel as any)[mixin] = (MODEL_STATIC_MIXINS as any)[mixin].bind(FilterRegressionModel);
    }
  });

  after(() => {
    DI.clearCache();
  });

  it('a mixed AND/OR chain groups per statement, not retroactively', () => {
    const out = q().where('Age', '>', 18).where('Active', true).orWhere('Role', 'admin').toDB();

    // Before 00a81987f this was `Age > ? OR Active = ? OR Role = ?` — the trailing orWhere
    // rewrote the connector of every earlier statement.
    expect(out.expression).to.contain('`Age` > ? AND `Active` = ? OR `Role` = ?');
    // `true` binds as 1: the SQLite driver's boolean converter runs before binding.
    expect(out.bindings).to.deep.equal([18, 1, 'admin']);
  });

  it('a leading orWhere does not emit a dangling OR', () => {
    const out = q().orWhere('Age', 18).orWhere('Role', 'admin').toDB();

    expect(out.expression).to.contain('`Age` = ? OR `Role` = ?');
    expect(out.expression).to.not.match(/WHERE\s+OR/);
    expect(out.bindings).to.deep.equal([18, 'admin']);
  });

  it('filter() in AND mode produces a pure conjunction inside one group', () => {
    const filters = [f('Age', 'gt', 18), f('Active', 'eq', true), f('Role', 'eq', 'admin')];
    const out = (q() as any).filter(filters, FilterableLogicalOperators.And).toDB();

    // orm-http wraps the whole filter set in a single andWhere(...) group, so the group is
    // isolated from anything else on the query and the connector change cannot leak into it.
    expect(out.expression).to.contain('( `Age` > ? AND `Active` = ? AND `Role` = ? )');
    // `true` binds as 1: the SQLite driver's boolean converter runs before binding.
    expect(out.bindings).to.deep.equal([18, 1, 'admin']);
  });

  it('filter() in OR mode produces a pure disjunction inside one group', () => {
    const filters = [f('Age', 'gt', 18), f('Active', 'eq', true), f('Role', 'eq', 'admin')];
    const out = (q() as any).filter(filters, FilterableLogicalOperators.Or).toDB();

    expect(out.expression).to.contain('( `Age` > ? OR `Active` = ? OR `Role` = ? )');
    // `true` binds as 1: the SQLite driver's boolean converter runs before binding.
    expect(out.bindings).to.deep.equal([18, 1, 'admin']);
  });

  it('isnull and notnull compile to IS NULL / IS NOT NULL, not a comparison with a bound null', () => {
    const and = (q() as any).filter([f('ClosedAt', 'isnull'), f('Role', 'eq', 'admin')], FilterableLogicalOperators.And).toDB();
    expect(and.expression).to.contain('( `ClosedAt` IS NULL AND `Role` = ? )');
    expect(and.bindings).to.deep.equal(['admin']);

    const or = (q() as any).filter([f('Role', 'eq', 'admin'), f('ClosedAt', 'notnull')], FilterableLogicalOperators.Or).toDB();
    expect(or.expression).to.contain('( `Role` = ? OR `ClosedAt` IS NOT NULL )');
    expect(or.bindings).to.deep.equal(['admin']);
  });

  it('a filter group stays AND-joined to a where outside it', () => {
    const filters = [f('Age', 'gt', 18), f('Role', 'eq', 'admin')];
    const out = (q().where('Id', 5) as any).filter(filters, FilterableLogicalOperators.Or).toDB();

    // The pre-existing `Id = ?` must remain ANDed to the OR group, not absorbed into it.
    expect(out.expression).to.contain('`Id` = ? AND ( `Age` > ? OR `Role` = ? )');
    expect(out.bindings).to.deep.equal([5, 18, 'admin']);
  });

  it('an explicitly wrapped group is the documented migration for the old behaviour', () => {
    const out = q()
      .where(function (this: any) {
        this.where('Age', 18).where('Active', true);
      })
      .orWhere('Role', 'admin')
      .toDB();

    expect(out.expression).to.contain('( `Age` = ? AND `Active` = ? ) OR `Role` = ?');
    // `true` binds as 1: the SQLite driver's boolean converter runs before binding.
    expect(out.bindings).to.deep.equal([18, 1, 'admin']);
  });

  it('applies a nested group as one bracketed condition, ANDed to its siblings', () => {
    // The multi-column search case: one text matched against several columns, while the filter
    // narrowing the pool keeps ANDing. Flattening the group would turn that AND into an OR and
    // widen the result to every row in every pool.
    const filters = [
      f('Role', 'eq', 'admin'),
      {
        op: FilterableLogicalOperators.Or,
        filters: [f('Age', 'eq', 18), f('Active', 'eq', true)],
      },
    ];

    const out = (q() as any)
      .filter(filters, FilterableLogicalOperators.And)
      .toDB();

    expect(out.expression).to.contain('`Role` = ? AND ( `Age` = ? OR `Active` = ? )');
    expect(out.bindings).to.deep.equal(['admin', 18, 1]);
  });

  it('rejects a group whose column is not filterable, like any other condition', () => {
    const filters = [
      {
        op: FilterableLogicalOperators.Or,
        filters: [f('Secret', 'eq', 'x')],
      },
    ];

    expect(() =>
      (q() as any).filter(filters, FilterableLogicalOperators.And).toDB(),
    ).to.throw(/not filterable/);
  });

  it('ORs a group against its siblings when the outer level is OR', () => {
    // The outer operator decides how the group JOINS the list; the group's own decides what
    // happens inside it. Mixing the two up is the easy mistake here.
    const filters = [
      f('Role', 'eq', 'admin'),
      {
        op: FilterableLogicalOperators.And,
        filters: [f('Age', 'gt', 18), f('Active', 'eq', true)],
      },
    ];

    const out = (q() as any).filter(filters, FilterableLogicalOperators.Or).toDB();

    expect(out.expression).to.contain('`Role` = ? OR ( `Age` > ? AND `Active` = ? )');
    expect(out.bindings).to.deep.equal(['admin', 18, 1]);
  });

  it('defaults a group with no operator to AND, like the top level', () => {
    const filters = [
      {
        filters: [f('Age', 'gt', 18), f('Role', 'eq', 'admin')],
      },
    ];

    const out = (q() as any).filter(filters, FilterableLogicalOperators.And).toDB();

    expect(out.expression).to.contain('( `Age` > ? AND `Role` = ? )');
    expect(out.bindings).to.deep.equal([18, 'admin']);
  });

  it('keeps two groups independent of each other', () => {
    // The shape a search produces once a second multi-column condition joins it.
    const filters = [
      {
        op: FilterableLogicalOperators.Or,
        filters: [f('Age', 'eq', 18), f('Age', 'eq', 21)],
      },
      {
        op: FilterableLogicalOperators.Or,
        filters: [f('Role', 'eq', 'admin'), f('Role', 'eq', 'editor')],
      },
    ];

    const out = (q() as any).filter(filters, FilterableLogicalOperators.And).toDB();

    expect(out.expression).to.contain('( `Age` = ? OR `Age` = ? ) AND ( `Role` = ? OR `Role` = ? )');
    expect(out.bindings).to.deep.equal([18, 21, 'admin', 'editor']);
  });

  it('leaves a group holding a single condition unbracketed in effect', () => {
    // One searched column is the degenerate case of the same shape - it has to behave like a
    // plain condition rather than throw or drop out.
    const filters = [
      f('Role', 'eq', 'admin'),
      { op: FilterableLogicalOperators.Or, filters: [f('Age', 'gt', 18)] },
    ];

    const out = (q() as any).filter(filters, FilterableLogicalOperators.And).toDB();

    expect(out.expression).to.contain('`Role` = ?');
    expect(out.expression).to.contain('`Age` > ?');
    expect(out.bindings).to.deep.equal(['admin', 18]);
  });

  it('ignores an empty group instead of emitting a bare pair of brackets', () => {
    const filters = [f('Role', 'eq', 'admin'), { op: FilterableLogicalOperators.Or, filters: [] }];

    const out = (q() as any).filter(filters, FilterableLogicalOperators.And).toDB();

    expect(out.expression).to.contain('`Role` = ?');
    expect(out.expression).to.not.match(/\(\s*\)/);
    expect(out.bindings).to.deep.equal(['admin']);
  });

  it('rejects an operator the column does not allow, inside a group too', () => {
    // `Role` is @Filterable(['eq']) - nesting must not become a way around that.
    const filters = [
      {
        op: FilterableLogicalOperators.Or,
        filters: [f('Role', 'like', 'adm')],
      },
    ];

    expect(() =>
      (q() as any).filter(filters, FilterableLogicalOperators.And).toDB(),
    ).to.throw(/not allowed for column/);
  });

  it('ORs a column with a custom query against its siblings when the level is OR', () => {
    const out = (q() as any).filter([f('Age', 'eq', 18), f('search', 'like', 'adm')], FilterableLogicalOperators.Or).toDB();

    expect(out.expression).to.match(/`Age` = \? OR \(\s*`Role` LIKE \?\s*\)/);
    expect(out.bindings).to.deep.equal([18, '%adm%']);
  });

  // `Role` is filterable with `eq` only on the model; the third argument of filter() gives it the list operators.
  const listColumns: IColumnFilter<unknown>[] = [
    { column: 'Age', operators: ['gt'] },
    { column: 'Role', operators: ['in', 'nin'] },
  ];

  it('ORs an in filter as one bracketed condition', () => {
    const out = (FilterRegressionModel.query() as ISelectQueryBuilder<unknown>).filter([f('Age', 'gt', 18), f('Role', 'in', ['admin', 'owner'])], FilterableLogicalOperators.Or, listColumns).toDB() as ICompilerOutput;

    expect(out.expression).to.contain('( `Age` > ? OR ( `Role` IN (?,?) ) )');
    expect(out.bindings).to.deep.equal([18, 'admin', 'owner']);
  });

  it('ORs a nin filter as one bracketed condition', () => {
    const out = (FilterRegressionModel.query() as ISelectQueryBuilder<unknown>).filter([f('Age', 'gt', 18), f('Role', 'nin', ['guest'])], FilterableLogicalOperators.Or, listColumns).toDB() as ICompilerOutput;

    expect(out.expression).to.contain('( `Age` > ? OR ( `Role` NOT IN (?) ) )');
    expect(out.bindings).to.deep.equal([18, 'guest']);
  });

  it('ORs an exists and an n-exists filter as one bracketed condition each', () => {
    const relationColumns: IColumnFilter<unknown>[] = [
      { column: 'Age', operators: ['gt'] },
      { column: 'Author', operators: ['exists', 'n-exists'] },
    ];
    const compile = (operator: string) => ((FilterRegressionBook.query() as ISelectQueryBuilder<unknown>).filter([f('Age', 'gt', 18), f('Author', operator)], FilterableLogicalOperators.Or, relationColumns).toDB() as ICompilerOutput).expression;

    expect(compile('exists')).to.contain('( `Age` > ? OR ( `author_id` IS NOT NULL ) )');
    // whereNotExists() on a belongs-to without a callback compiles the same clause as whereExist() (docs/orm/06-relations.md), a defect of its own: only the bracket is pinned
    expect(compile('n-exists')).to.contain('( `Age` > ? OR ( `author_id` IS ');
  });

  it('ORs a has-many exists and n-exists filter as EXISTS and NOT EXISTS', () => {
    const relationColumns: IColumnFilter<unknown>[] = [
      { column: 'Name', operators: ['eq'] },
      { column: 'Books', operators: ['exists', 'n-exists'] },
    ];
    const compile = (operator: string) => ((FilterRegressionAuthor.query() as ISelectQueryBuilder<unknown>).filter([f('Name', 'eq', 'x'), f('Books', operator)], FilterableLogicalOperators.Or, relationColumns).toDB() as ICompilerOutput).expression;

    expect(compile('exists')).to.contain('( `Name` = ? OR ( EXISTS ( SELECT');
    expect(compile('n-exists')).to.contain('( `Name` = ? OR ( NOT EXISTS ( SELECT');
  });

  it('ORs an in-set and a nin-set filter as one bracketed condition each', () => {
    const setColumns: IColumnFilter<unknown>[] = [
      { column: 'Age', operators: ['gt'] },
      { column: 'Role', operators: ['in-set', 'nin-set'] },
    ];
    const compile = (operator: string) => (FilterRegressionModel.query() as ISelectQueryBuilder<unknown>).filter([f('Age', 'gt', 18), f('Role', operator, ['admin'])], FilterableLogicalOperators.Or, setColumns).toDB() as ICompilerOutput;

    // the set predicate's text is dialect-specific: only the bracket and the negation are pinned
    const inSet = compile('in-set');
    const notInSet = compile('nin-set');
    expect(inSet.expression).to.contain('( `Age` > ? OR ( ');
    expect(inSet.expression).to.not.contain('NOT');
    expect(notInSet.expression).to.contain('( `Age` > ? OR ( ');
    expect(notInSet.expression).to.contain('NOT');
    expect(inSet.bindings).to.have.length(2);
    expect(notInSet.bindings).to.have.length(2);
  });

  it('escapes the LIKE wildcards of a like value and declares the escape character', () => {
    const out = compiledFilter([f('Age', 'like', '5%_~'), f('Age', 'like', '%')], FilterableLogicalOperators.Or);

    expect(out.expression).to.contain("( `Age` LIKE ? ESCAPE '~' OR `Age` LIKE ? ESCAPE '~' )");
    expect(out.bindings).to.deep.equal(['%5~%~_~~%', '%~%%']);
  });

  it('escapes the like value of a column copied from a related model', () => {
    const out = compiledFilter([f('Author.Name', 'like', '_')], FilterableLogicalOperators.And);

    expect(out.expression).to.match(/`Name` LIKE \? ESCAPE '~'/);
    expect(out.bindings).to.deep.equal(['%~_%']);
  });

  it('puts a LikeLiteral on an aggregate column into HAVING, escaped', () => {
    const out = q().where('Total', 'like', LikeLiteral.contains('_')).toDB();

    expect(out.expression).to.contain("HAVING `Total` LIKE ? ESCAPE '~'");
    expect(out.bindings).to.deep.equal(['%~_%']);
  });

  it('filters by a column copied from a related model', () => {
    const out = (q() as any).filter([f('Author.Name', 'eq', 'kowalski'), f('Age', 'gt', 18)], FilterableLogicalOperators.And).toDB();

    expect(out.expression).to.contain('LEFT JOIN `filter_regression_author`');
    expect(out.expression).to.match(/`Name` = \?/);
    expect(out.expression).to.match(/`Age` > \?/);
    expect(out.bindings).to.have.members(['kowalski', 18]);
  });

  it('puts an aggregate column into HAVING', () => {
    const out = (q() as any).filter([f('Age', 'gt', 18), f('Total', 'gt', 3)], FilterableLogicalOperators.And).toDB();

    expect(out.expression).to.contain('HAVING `Total` > ?');
    expect(out.expression).to.contain('( `Age` > ? )');
    expect(out.bindings).to.deep.equal([18, 3]);
  });

  it('rejects an aggregate column ORed with other filters instead of dropping the OR', () => {
    expect(() => compiledFilter([f('Age', 'gt', 18), f('Total', 'gt', 3)], FilterableLogicalOperators.Or)).to.throw(InvalidArgument);
  });

  it('ORs a relation column as an EXISTS inside the filter group', () => {
    const out = compiledFilter([f('Age', 'gt', 18), f('Author.Name', 'eq', 'x')], FilterableLogicalOperators.Or);

    expect(out.expression).to.contain('( `Age` > ? OR ( `author_id` IS NOT NULL AND EXISTS ( SELECT * FROM `filter_regression_author` as `filter_regression_author_exists` WHERE `filter_regression_author_exists`.`Name` = ? AND `filter_regression_author_exists`.`Id` = `filter_regression`.`author_id` ) ) )');
    expect(out.bindings).to.deep.equal([18, 'x']);
  });

  it('ANDs a relation column inside an and group under an or level', () => {
    const group: IFilterEntry = { op: FilterableLogicalOperators.And, filters: [f('Age', 'lt', 5), f('Author.Name', 'eq', 'x')] };
    const out = (FilterRegressionModel.query() as ISelectQueryBuilder<unknown>).filter([f('Age', 'gt', 18), group], FilterableLogicalOperators.Or).toDB() as ICompilerOutput;

    expect(out.expression).to.contain('`Age` > ? OR ( `Age` < ? AND ( `author_id` IS NOT NULL AND EXISTS (');
    expect(out.bindings).to.deep.equal([18, 5, 'x']);
  });

  it('keeps a relation column at an and level on the root query, populated', () => {
    const out = compiledFilter([f('Age', 'gt', 18), f('Author.Name', 'eq', 'x')], FilterableLogicalOperators.And);

    expect(out.expression).to.contain('LEFT JOIN `filter_regression_author`');
  });

  it('reports invalid filters as InvalidArgument, a client error', () => {
    expect(() => (q() as any).filter([f('Secret', 'eq', 'x')])).to.throw(InvalidArgument);
    expect(() => (q() as any).filter(Array.from({ length: 101 }, () => f('Age', 'eq', 1)))).to.throw(InvalidArgument);
  });

  it('applies a group nested inside another group', () => {
    // The builder walks whatever arrives; the schema only advertises one level, so this pins the
    // runtime half rather than the contract.
    const filters = [
      {
        op: FilterableLogicalOperators.Or,
        filters: [
          f('Age', 'eq', 18),
          {
            op: FilterableLogicalOperators.And,
            filters: [f('Role', 'eq', 'admin'), f('Active', 'eq', true)],
          },
        ],
      },
    ];

    const out = (q() as any).filter(filters, FilterableLogicalOperators.And).toDB();

    expect(out.expression).to.contain('`Age` = ? OR ( `Role` = ? AND `Active` = ? )');
    expect(out.bindings).to.deep.equal([18, 'admin', 1]);
  });
});

/**
 * The schema half. `filter()` above proves the builder can execute a nested group; this proves the
 * validator lets one through in the first place - the two failed independently, and the reported
 * bug was the schema rejecting a payload the builder would have handled fine.
 */
describe('orm-http filter schema accepts what the builder executes', () => {
  // ajv is CommonJS; under this tsconfig the constructor sits on `.default`.
  const Ajv = ((AjvModule as any).default ?? AjvModule) as new (o?: unknown) => {
    validate: (schema: unknown, data: unknown) => boolean;
  };

  const validate = (filter: unknown): boolean => {
    const ajv = new Ajv({ allErrors: true, strict: false });
    return ajv.validate(
      (FilterRegressionModel as any).filterSchema(),
      filter,
    ) as boolean;
  };

  it('accepts a nested OR group beside a plain condition', () => {
    // The exact shape a multi-column search sends: one condition narrowing the set, and a group
    // ORing the searched columns. Every `anyOf` variant used to require `Column`/`Operator`,
    // which a group has neither of, so this answered 400 and the search could not be built.
    expect(
      validate({
        op: 'and',
        filters: [
          { Column: 'Role', Operator: 'eq', Value: 'admin' },
          {
            op: 'or',
            filters: [
              { Column: 'Age', Operator: 'like', Value: 'FAKE' },
              { Column: 'Role', Operator: 'eq', Value: 'FAKE' },
            ],
          },
        ],
      }),
    ).to.equal(true);
  });

  it('accepts a flat list, unchanged', () => {
    expect(
      validate({
        op: 'and',
        filters: [{ Column: 'Age', Operator: 'gt', Value: 18 }],
      }),
    ).to.equal(true);
  });

  it('rejects an operator the column does not allow, inside a group', () => {
    // `Role` is @Filterable(['eq']); nesting must not be a way around that.
    expect(
      validate({
        op: 'and',
        filters: [
          {
            op: 'or',
            filters: [{ Column: 'Role', Operator: 'like', Value: 'x' }],
          },
        ],
      }),
    ).to.equal(false);
  });

  it('accepts a nested group for a column list given to @Filter, not only for a model', () => {
    const ajv = new Ajv({ allErrors: true, strict: false });
    const schema = filterSchemaFor([
      { column: 'Login', operators: ['like'] },
      { column: 'Email', operators: ['like'] },
    ]);
    const search = { op: 'or', filters: [{ Column: 'Login', Operator: 'like', Value: 'kow' }, { Column: 'Email', Operator: 'like', Value: 'kow' }] };

    expect(ajv.validate(schema, { op: 'and', filters: [search] })).to.equal(true);
    expect(ajv.validate(schema, { op: 'and', filters: [{ op: 'or', filters: [{ Column: 'Login', Operator: 'eq', Value: 'x' }] }] })).to.equal(false);
  });

  it('rejects a column that is not filterable, inside a group', () => {
    expect(
      validate({
        op: 'and',
        filters: [
          {
            op: 'or',
            filters: [{ Column: 'Secret', Operator: 'eq', Value: 'x' }],
          },
        ],
      }),
    ).to.equal(false);
  });
});
