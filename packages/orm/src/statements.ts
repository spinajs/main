import type { IJoinBuilder, IJoinStatementOptions, IJoinedTable, JoinMiddlewareLists } from './interfaces.js';
import type { SelectQueryBuilder, WhereBuilder, RawQuery, QueryBuilder } from './builders.js';
import { ColumnMethods, SqlOperator, WhereBoolean } from './enums.js';
import { NewInstance, Container, Inject } from '@spinajs/di';
import type { Class, Constructor, IContainer } from '@spinajs/di';
import _ from 'lodash';
import type { IColumnDescriptor } from './interfaces.js';
import type { ModelBase } from './model.js';
import { Lazy } from '@spinajs/util';
import { InvalidArgument } from '@spinajs/exceptions';
import { extractModelDescriptor } from './descriptor.js';
import { noteRawSql } from './explain/raw-sql.js';
import type { BuilderExecution } from './extensions.js';

const MERGED_INTO_JOIN: BuilderExecution = { kind: 'merged', into: 'join' };

type StatementParent = QueryBuilder | SelectQueryBuilder | WhereBuilder<any>;

export interface IQueryStatementResult {
  Statements: string[];
  Bindings: any[];
}

export interface IQueryStatement {
  TableAlias: string;

  /**
   * Boolean connector that precedes this statement inside a WHERE/HAVING clause.
   * The very first statement in a clause has no leading connector (the value is
   * ignored). Subsequent statements are joined by their own connector, so
   * `where(a).where(b).orWhere(c)` compiles to `a AND b OR c`.
   */
  Boolean: WhereBoolean;

  // set by whereOnJoin() - statement is emitted in the relation JOIN ON clause
  // instead of parent query WHERE
  OnJoin?: boolean;

  // a condition the ORM added (createQuery's soft-delete and archive filters, a keyset page predicate, a belongsTo
  // populate callback's group, the owner key of a lazy relation populate, the correlation predicate of a whereExist()
  // sub-select): compiled ANDed
  // with the other statements as one group; withDeleted() / withArchived() remove only a marked filter on their column
  Scope?: boolean;

  /** A condition on an aggregate column of the model: it compiles into HAVING. */
  readonly IsAggregate?: boolean;

  /**
   * The select that took this statement over from another builder (`mergeBuilder()`, `mergeStatements()`,
   * `mergeStatementsAsGroup()`): the statement reads that builder's alias, so the select's `clone()` copies it without
   * rebinding it to the copy.
   */
  MergedInto?: SelectQueryBuilder;

  // set by a query middleware on a condition that says which rows exist for the statement at all (a tenant): the
  // recursive member of a CTE keeps a top-level one, as it keeps the soft-delete and archive filters
  RowFilter?: boolean;

  // the AND group a nested relation's conditions arrived in when they were merged into this query. On the statement, not
  // on its builder: a many-to-many junction query takes over every statement of its target query, and only the groups the
  // target had from its nested relations may leave the junction's group.
  RelationGroup?: boolean;

  /** The statements this one holds: a group's conditions, a join's ON conditions and the joins nested in it. */
  nested?(): readonly IQueryStatement[];

  /** The select this statement compiles into its own SQL as a sub-query. */
  readonly SubQuery?: SelectQueryBuilder;

  build(): IQueryStatementResult;

  clone(parent?: StatementParent): IQueryStatement;
}

export abstract class QueryStatement implements IQueryStatement {
  protected _tableAlias: string | undefined;

  protected _boolean: WhereBoolean = WhereBoolean.AND;

  protected _onJoin: boolean = false;

  public Scope = false;

  public MergedInto: SelectQueryBuilder | undefined = undefined;

  public RowFilter = false;

  public RelationGroup = false;

  public IsAggregate = false;

  public get TableAlias(): string {
    return this._tableAlias ?? '';
  }

  public set TableAlias(alias: string) {
    this._tableAlias = alias;
  }

  public get Boolean(): WhereBoolean {
    return this._boolean;
  }

  public set Boolean(op: WhereBoolean) {
    this._boolean = op;
  }

  public get OnJoin(): boolean {
    return this._onJoin;
  }

  public set OnJoin(onJoin: boolean) {
    this._onJoin = onJoin;
  }

  constructor(tableAlias?: string | null) {
    this._tableAlias = tableAlias ?? undefined;
  }

  public abstract build(): IQueryStatementResult;

  /**
   * A copy with every field and mark of this statement, for `parent`. A statement that reads its builder, or holds a
   * nested one, overrides this and moves those fields of the {@link copy} to `parent`: a query often gets its alias
   * after it was copied. A statement merged in from another builder is copied without a parent and keeps its builder.
   */
  public clone(_parent?: StatementParent): IQueryStatement {
    return this.copy();
  }

  /** For an override of {@link clone}: the copy, still reading the builders this statement reads. */
  protected copy(): this {
    const copy = Object.assign(Object.create(Object.getPrototypeOf(this) as object) as this, this);
    copy.MergedInto = undefined;
    return copy;
  }
}

/** A condition that reads the alias or the connection of the builder it was added to. */
abstract class BuilderStatement extends QueryStatement {
  constructor(protected _builder: WhereBuilder<any>) {
    super();
  }

  public clone(parent?: StatementParent): IQueryStatement {
    const copy = this.copy();
    copy._builder = (parent ?? this._builder) as WhereBuilder<any>;
    return copy;
  }
}

@NewInstance()
export abstract class RawQueryStatement extends QueryStatement {
  private readonly _text: string;
  protected _bindings: any[];

  // where(RawQuery) copies the text in when the query is built, so the compile marks it here, not on RawQuery.Query
  protected get _query(): string {
    noteRawSql();
    return this._text;
  }

  constructor(query: string, bindings?: any[]) {
    super();

    this._text = query || '';
    this._bindings = bindings || [];
  }

  // Not `_query`: that getter notes raw SQL for the compile that is running.
  public get Query(): string {
    return this._text;
  }

  public get Bindings(): readonly unknown[] {
    const bindings: readonly unknown[] = this._bindings;
    return bindings;
  }
}

@NewInstance()
@Inject(Container)
export abstract class WithRecursiveStatement extends QueryStatement {
  constructor(protected container: IContainer, protected _name: string, protected _query: SelectQueryBuilder, protected _rcKeyName: string, protected _pkName: string) {
    super(null);
  }

  public clone(parent?: StatementParent): IQueryStatement {
    const copy = this.copy();
    copy._query = (parent ?? this._query) as SelectQueryBuilder;
    return copy;
  }
}
@NewInstance()
export abstract class GroupByStatement extends QueryStatement {
  protected _expr: string | RawQuery;

  constructor(expression: string | RawQuery, tableAlias: string) {
    super(tableAlias);

    this._expr = expression;
  }

  public get Expression(): string | RawQuery {
    return this._expr;
  }
}

@NewInstance()
export abstract class BetweenStatement extends QueryStatement {
  protected _val: any[];
  protected _not: boolean;
  protected _column: string;
  /** What the bounds are converted with, as `where(column, 'between', ...)` converts them; without it they are bound as given. */
  protected _conversion?: { container: IContainer; model?: Constructor<ModelBase> };

  constructor(column: string, val: any[], not: boolean, tableAlias: string, conversion?: { container: IContainer; model?: Constructor<ModelBase> }) {
    super(tableAlias);

    this._val = val || [];
    this._not = not || false;
    this._column = column || '';
    this._conversion = conversion;
    this.IsAggregate = isAggregateColumn(conversion?.model, this._column);
  }
}
const WHERE_GROUP = Symbol.for('@spinajs/orm:WhereQueryStatement');

@NewInstance()
export abstract class WhereQueryStatement extends QueryStatement {
  /** `instanceof` fails for a group from a second loaded copy of the ORM (cjs next to mjs); the registry symbol does not. */
  public static isGroup(statement: unknown): statement is WhereQueryStatement {
    return (statement as Record<symbol, unknown> | null | undefined)?.[WHERE_GROUP] === true;
  }

  protected _builder: WhereBuilder<any>;
  protected _not: boolean;

  constructor(builder: WhereBuilder<any>, not = false) {
    super();
    this._builder = builder;
    this._not = not;
  }

  public get Builder(): WhereBuilder<any> {
    return this._builder;
  }

  public get TableAlias(): string {
    return super.TableAlias;
  }

  public set TableAlias(alias: string) {
    super.TableAlias = alias;
    // The nested builder reads its parent's alias live; a group a belongs-to populate merged in reads the relation's.
    if (this._builder.TableAlias === alias) {
      this._builder.Statements.forEach((s) => (s.TableAlias = alias));
    }
  }

  /** True for the group `whereNot(fn)` builds: `NOT ( … )`. */
  public get Not(): boolean {
    return this._not;
  }

  public nested(): readonly IQueryStatement[] {
    return this._builder.Statements;
  }

  public clone(parent?: StatementParent): IQueryStatement {
    const copy = this.copy();
    copy._builder = this._builder.clone((parent ?? this._builder.Parent ?? this._builder) as WhereBuilder<any>);
    return copy;
  }
}
Object.defineProperty(WhereQueryStatement.prototype, WHERE_GROUP, { value: true });

@NewInstance()
export abstract class LazyQueryStatement extends QueryStatement {
  constructor(protected callback: Lazy<unknown>, protected context: unknown) {
    super();
  }

  public clone(parent?: StatementParent): IQueryStatement {
    const copy = this.copy();
    copy.context = parent ?? this.context;
    return copy;
  }
}

/** The descriptor column a where condition names; throws when the model has no such column, key or property. */
function modelColumn(model: Constructor<ModelBase> | undefined, column: string | Wrap, desc = model ? extractModelDescriptor(model) : undefined): IColumnDescriptor | undefined {
  if (!model || typeof column !== 'string') {
    return undefined;
  }

  const columnDesc = desc?.Columns.find((x) => x.Name === column);

  // Allow primary key columns and any model property even if not explicitly in Columns array
  // Some properties may be defined without decorators or only with @Primary
  if (!columnDesc && !desc?.PrimaryKey.includes(column) && !(column in model.prototype)) {
    throw new InvalidArgument(`column ${column} not exists in model ${model.name}`);
  }

  return columnDesc;
}

@NewInstance()
export abstract class WhereStatement extends QueryStatement {
  protected _column: string | Wrap;
  protected _operator: SqlOperator;
  protected _value: any;
  protected _container: Container;
  protected _model: Constructor<ModelBase>;
  protected _builder: WhereBuilder<unknown>;

  public get Column() {
    return this._column;
  }

  public get Operator() {
    return this._operator;
  }

  public get Value() {
    return this._value;
  }

  constructor(column: string | Wrap, operator: SqlOperator, value: any, builder: WhereBuilder<unknown>) {
    super();
    this._column = column;
    this._operator = operator;
    this._value = value;

    if (LikeLiteral.is(value) && String(operator).toLowerCase() !== String(SqlOperator.LIKE)) {
      throw new InvalidArgument(`a LikeLiteral is an operand of the like operator only, got ${operator}`);
    }

    this.attach(builder);
  }

  public clone(parent?: StatementParent): IQueryStatement {
    const copy = this.copy();
    copy.attach((parent ?? this._builder) as WhereBuilder<unknown>);
    return copy;
  }

  private attach(builder: WhereBuilder<unknown>): void {
    this._builder = builder;
    this._container = builder.Container;
    this._model = builder.Model;
    this.IsAggregate = modelColumn(this._model, this._column)?.Aggregate ?? false;
  }
}

@NewInstance()
export class Wrap {
  public Column: string;
  public Wrapper: Class<WrapStatement>;

  constructor(column: string, wrapper: Class<WrapStatement>) {
    this.Column = column;
    this.Wrapper = wrapper;
  }
}

@NewInstance()
export abstract class WrapStatement {
  protected _value: any;
  protected _tableAlias: string;

  constructor(value: any, tableAlias: string) {
    this._tableAlias = tableAlias;
    this._value = value;
  }

  public abstract wrap(): string;
}

@NewInstance()
export abstract class DateWrapper extends WrapStatement {}

@NewInstance()
export abstract class DateTimeWrapper extends WrapStatement {}

@NewInstance()
export abstract class TextWrapper extends WrapStatement {}

/** The column's text read as a decimal number; text that is no number does not fail a select. */
@NewInstance()
export abstract class NumberWrapper extends WrapStatement {}

@NewInstance()
export abstract class LowerWrapper extends WrapStatement {}

/** A column of an enclosing query, for a statement of a correlated sub-query; see {@link outer}. */
export class OuterColumn {
  constructor(
    public readonly Column: string | Wrap,
    public readonly Levels: number,
  ) {}
}

/**
 * `whereColumn('scope_id', '=', outer('id'))`: a column of the query the sub-query is attached to with
 * `whereExist()` / `whereIn()`. `levels` 2 is the query that one is attached to, and so on.
 */
export function outer(column: string | Wrap, levels = 1): OuterColumn {
  if (!Number.isInteger(levels) || levels < 1) {
    throw new InvalidArgument(`outer(): levels must be a positive integer, got ${levels}`);
  }

  return new OuterColumn(column, levels);
}

/** What a {@link SessionSettingStatement} compares with a transaction-local session setting. */
export type SessionSettingMatch =
  | { readonly kind: 'equals'; readonly value: string }
  | { readonly kind: 'list'; readonly column: string | Wrap; readonly fallback?: string }
  | { readonly kind: 'records'; readonly fields: Readonly<Record<string, string | Wrap>>; readonly where: Readonly<Record<string, string>> }
  | { readonly kind: 'column'; readonly column: string | Wrap };

// The dialects write these names into SQL text, so only names that need no quoting pass.
const SETTING_NAME = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$/;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * A condition on a setting that `ConnectionSessionSettings` set for the transaction: `equals` compares its text,
 * `list` and `records` read it as a JSON array of strings or of objects (an unset or empty setting is its `fallback`, else an empty list),
 * `column` compares a column with its text.
 */
@NewInstance()
export abstract class SessionSettingStatement extends BuilderStatement {
  public readonly Match: SessionSettingMatch;

  constructor(
    public readonly Setting: string,
    match: SessionSettingMatch,
    builder: WhereBuilder<any>,
  ) {
    super(builder);

    // Copied, so a key the caller adds to its own object later never reaches SQL text unvalidated.
    this.Match = match.kind === 'records' ? Object.freeze({ kind: 'records', fields: Object.freeze({ ...match.fields }), where: Object.freeze({ ...match.where }) }) : match;

    for (const name of [Setting, ...(match.kind === 'list' && match.fallback !== undefined ? [match.fallback] : [])]) {
      if (!SETTING_NAME.test(name)) {
        throw new InvalidArgument(`a session setting name is a dotted identifier such as 'app.user', got '${name}'`);
      }
    }

    if (this.Match.kind === 'records') {
      if (Object.keys(this.Match.fields).length === 0) {
        throw new InvalidArgument('whereInSessionRecords(): name at least one field');
      }
      for (const name of [...Object.keys(this.Match.fields), ...Object.keys(this.Match.where)]) {
        if (!FIELD_NAME.test(name)) {
          throw new InvalidArgument(`a session record field is an identifier, got '${name}'`);
        }
      }
    }
  }
}

/** The database user running the statement is a member of `Role`, directly or through other roles. */
@NewInstance()
export abstract class RoleMembershipStatement extends BuilderStatement {
  constructor(
    public readonly Role: string,
    builder: WhereBuilder<any>,
  ) {
    super(builder);
    if (typeof Role !== 'string' || Role === '') {
      throw new InvalidArgument('whereMemberOfRole(): name the role');
    }
  }
}

/** Which policies {@link PolicyExistsStatement} counts: `permissive` true or false narrows to that kind, `except` leaves names out. */
export interface PolicyFilter {
  readonly permissive?: boolean;
  readonly except?: readonly string[];
}

/** `Table` has a row level security policy that `Filter` keeps, read from the engine's catalog when the statement runs. */
@NewInstance()
export abstract class PolicyExistsStatement extends BuilderStatement {
  public readonly Filter: PolicyFilter;

  constructor(
    public readonly Table: string,
    filter: PolicyFilter,
    builder: WhereBuilder<any>,
  ) {
    super(builder);
    if (typeof Table !== 'string' || Table === '') {
      throw new InvalidArgument('wherePolicyExists(): name the table');
    }
    if (filter.except !== undefined && !Array.isArray(filter.except)) {
      throw new InvalidArgument('wherePolicyExists(): except is a list of policy names');
    }
    this.Filter = Object.freeze({ ...filter, ...(filter.except !== undefined ? { except: Object.freeze([...filter.except]) } : {}) });

    // A null name would make `polname NOT IN (NULL)`, never true, so a negated read would pass whatever policies exist.
    if (this.Filter.except?.some((name) => typeof name !== 'string' || name === '')) {
      throw new InvalidArgument('wherePolicyExists(): a policy name in except is a non-empty string');
    }
    if (this.Filter.permissive !== undefined && typeof this.Filter.permissive !== 'boolean') {
      throw new InvalidArgument(`wherePolicyExists(): permissive is true, false or left out, got ${String(this.Filter.permissive)}`);
    }
  }
}

/** A part of {@link concat}: a value, bound as a parameter, or a column ( `outer()`, or a `Wrap` of the query's own column ). */
export type ConcatPart = string | number | OuterColumn | Wrap;

/** The text of `Parts` joined by the dialect's `SqlExpressions.concat`; see {@link concat}. */
export class ConcatExpression {
  constructor(public readonly Parts: readonly ConcatPart[]) {}
}

/**
 * `whereColumn('Key', '>=', concat('wait:', outer('Name'), '#'))`: the right side of `whereColumn()` as joined text.
 * A string or number part is always a bound value, never a column; reference a column with `outer()` or a `Wrap`.
 * On PostgreSQL a `concat()` of only value parts needs a cast (the parameter types are unknown); use at least one column part.
 */
export function concat(...parts: ConcatPart[]): ConcatExpression {
  if (parts.length === 0) {
    throw new InvalidArgument('concat(): at least one part is required');
  }

  return new ConcatExpression(parts);
}

@NewInstance()
export abstract class ColumnCompareStatement extends BuilderStatement {
  protected _left: string | Wrap;
  protected _operator: SqlOperator;
  protected _right: string | Wrap | OuterColumn | ConcatExpression;

  constructor(left: string | Wrap, operator: SqlOperator, right: string | Wrap | OuterColumn | ConcatExpression, builder: WhereBuilder<any>) {
    super(builder);
    this._left = left;
    this._operator = operator;
    this._right = right;
  }
}

@NewInstance()
export abstract class JoinStatement extends QueryStatement {
  protected _whereBuilder: SelectQueryBuilder<any>;

  protected _container: IContainer;

  constructor(protected _options: IJoinStatementOptions) {
    super(_options.sourceTableAlias);

    if ((_.isFunction(_options.callback) || _options.callback instanceof Lazy || _options.queryCallback) && _options.joinModel) {
      const joinModelDescriptor = extractModelDescriptor(_options.joinModel);
      const driver = joinModelDescriptor!.Driver!;
      const container = joinModelDescriptor!.Driver!.Container;

      this._whereBuilder = container.resolve<SelectQueryBuilder>('SelectQueryBuilder', [driver, _options.joinModel, undefined, true, MERGED_INTO_JOIN]);
      this._whereBuilder.database(driver.Options.Database!);
      if (_options.callback) {
        this._whereBuilder.where(_options.callback);
      }

      if (_options.queryCallback) {
        _options.queryCallback.call(this._whereBuilder);
      }

      // Stamped here, not by giving the builder this alias: a where group would keep a copy of the alias past nestUnder(),
      // and a sort by one of the callback's select aliases names an output column, which no table alias qualifies.
      const alias = this.Joined.alias;
      const columns = joinModelDescriptor!.Columns ?? [];
      // A select alias wins over a column of the same name, as validateSorts() and the database resolve it.
      const outputs: unknown[] = [...this._whereBuilder.getColumns().map((c) => ('Alias' in c ? c.Alias : undefined)), ...this._whereBuilder.getOrderable()];
      this._whereBuilder.getSorts().forEach((s) => {
        if (s.tableAlias === undefined && !outputs.includes(s.column) && columns.some((c) => c.Name === s.column && !c.Virtual)) s.tableAlias = alias;
      });

      // Merge columns/sort from the join sub-builder, but NOT its WHERE
      // statements — those are emitted in the JOIN's ON clause by build() so a
      // LEFT JOIN stays a LEFT JOIN (otherwise the condition lands in the main
      // WHERE and filters out rows the outer join is meant to keep).
      this._options.builder!.mergeBuilder(this._whereBuilder, false);
    }
  }

  /**
   * `into` is the builder whose SQL this join is part of; its query middlewares may add to the ON. `lists` holds the
   * middlewares the joins of this build were asked with, so a table joined twice resolves them once.
   */
  public abstract build(into?: IJoinBuilder, lists?: JoinMiddlewareLists): IQueryStatementResult;

  /** What this join reads, named as `SqlJoinStatement.build()` names it; a raw join names nothing. */
  public get Joined(): IJoinedTable {
    const { query, joinModel, joinTable, joinTableAlias, joinTableDriver } = this._options;
    if (query) return { table: undefined, alias: undefined, model: undefined };

    const descriptor = joinModel ? extractModelDescriptor(joinModel) : null;
    const separator = (descriptor ? descriptor.Driver : joinTableDriver)?.Options.AliasSeparator ?? '';
    const alias = joinTableAlias ? joinTableAlias : descriptor ? `${separator}${descriptor.Name}${separator}` : undefined;
    return { table: descriptor ? descriptor.TableName : joinTable, alias, model: joinModel };
  }

  public nested(): readonly IQueryStatement[] {
    const own = this._whereBuilder === undefined ? [] : this._whereBuilder.Statements;
    return [...own, ...(this._options.onStatements ?? []), ...(this._options.nestedJoins ?? [])];
  }

  public clone(parent?: StatementParent): IQueryStatement {
    const copy = this.copy();
    // The callbacks ran and merged when the join was made; the copy takes a copy of the builder they filled instead.
    copy._options = { ...this._options, builder: (parent as SelectQueryBuilder | undefined) ?? this._options.builder, callback: undefined, queryCallback: undefined };
    if (this._whereBuilder !== undefined) {
      copy._whereBuilder = this._whereBuilder.clone();
    }
    return copy;
  }

  /**
   * For `SelectQueryBuilder.clone()`: the columns this join's builder gave the query it was merged into, each paired
   * with the same column of `copy`, the clone of this statement.
   */
  public columnCopiesIn(copy: JoinStatement): Map<IQueryStatement, IQueryStatement> {
    const copies = new Map<IQueryStatement, IQueryStatement>();
    if (this._whereBuilder === undefined || copy._whereBuilder === undefined) {
      return copies;
    }

    const to = copy._whereBuilder.getColumns();
    this._whereBuilder.getColumns().forEach((c, k) => {
      if (k < to.length) {
        copies.set(c, to[k]);
      }
    });
    return copies;
  }

  /**
   * Namespaces this join under a populated relation's alias, and only when the alias was not
   * given explicitly: a `populate('Client', cb)` and `populate('Agency', cb)` that each join
   * the same model would otherwise both synthesise `$Model$` and collide in the parent query
   * ( "Not unique table/alias" ). `$Client$` + `TestScope` becomes `$Client.TestScope$`.
   */
  public nestUnder(ownerAlias: string, separator: string): void {
    if (this._options.joinTableAlias || !this._options.joinModel) {
      return;
    }

    const descriptor = extractModelDescriptor(this._options.joinModel);
    if (!descriptor) {
      return;
    }

    const merged = this.Joined.alias;
    const owner = separator ? ownerAlias.split(separator).join('') : ownerAlias;
    const nested = `${separator}${owner}.${descriptor.Name}${separator}`;
    this._options.joinTableAlias = nested;
    // The callback's sorts were merged under the alias this join had; they must name the one it compiles with.
    this._options.builder?.getSorts().forEach((s) => {
      if (s.tableAlias === merged) s.tableAlias = nested;
    });
  }
}

/** A condition on an aggregate column of the model belongs in HAVING. */
function isAggregateColumn(model: Constructor<ModelBase> | undefined, column: string | Wrap): boolean {
  if (!model || typeof column !== 'string') {
    return false;
  }

  return extractModelDescriptor(model)?.Columns.find((c) => c.Name === column)?.Aggregate ?? false;
}

function refuseUnmatchable(val: readonly unknown[] | undefined, not: boolean): void {
  // A driver binds NaN as NULL, and `NOT IN (..., NULL)` matches no row at all.
  if (val?.some((v) => Number.isNaN(v))) {
    throw new InvalidArgument(`value cannot be NaN`);
  }

  // `IN (1, NULL)` still matches 1, so only the negated form is refused.
  if (not && val?.some((v) => v === null || v === undefined)) {
    throw new InvalidArgument('whereNotIn() cannot exclude null or undefined; filter them out, or for NULL rows group it: where(function () { this.whereNotIn(column, list).orWhere(column, null); })');
  }
}

@NewInstance()
export abstract class InStatement extends QueryStatement {
  protected _val: unknown[];
  protected _not: boolean;
  protected _column: string | Wrap;
  protected _builder: SelectQueryBuilder<any>;

  constructor(column: string | Wrap, val: any[], not: boolean, builder: SelectQueryBuilder<any>) {
    super();

    refuseUnmatchable(val, not);

    this._val = val || [];
    this._not = not || false;
    this._column = column || '';
    this.attach(builder);
  }

  public clone(parent?: StatementParent): IQueryStatement {
    const copy = this.copy();
    copy.attach((parent ?? this._builder) as SelectQueryBuilder);
    return copy;
  }

  private attach(builder: SelectQueryBuilder): void {
    // Checked only against a column list read from the table, and only when the query reads that table: a
    // many-to-many populate reads the junction table under the target model.
    const model = builder?.Model;
    const desc = model ? extractModelDescriptor(model) : undefined;
    if (desc?.TableMissing === false && (builder.Table === undefined || builder.Table === desc.TableName)) {
      modelColumn(model, this._column, desc);
    }

    this._builder = builder;
    this.IsAggregate = isAggregateColumn(model, this._column);
  }

  public get Column() {
    return this._column;
  }

  public get Values(): readonly unknown[] {
    return this._val;
  }

  public get Not() {
    return this._not;
  }
}

@NewInstance()
export abstract class SelectQueryStatement extends QueryStatement {
  protected _builder: SelectQueryBuilder;
  constructor(builder: SelectQueryBuilder, tableAlias?: string) {
    super(tableAlias);
    this._builder = builder;
  }

  public get SubQuery(): SelectQueryBuilder {
    return this._builder;
  }

  /** The copy owns a copy of the sub-select, correlated with `parent`: its predicates name the alias of the outer query. */
  public clone(parent?: StatementParent): IQueryStatement {
    const copy = this.copy();
    copy._builder = this._builder.clone();
    if (parent) {
      copy._builder.correlateWith(parent as WhereBuilder<any>);
    }
    return copy;
  }
}

@NewInstance()
export abstract class ExistsQueryStatement extends SelectQueryStatement {
  protected _not: boolean;

  constructor(builder: SelectQueryBuilder, not: boolean) {
    super(builder);

    this._not = not || false;
  }

  /** True for `NOT ( … )` of this sub-select. */
  public get Not(): boolean {
    return this._not;
  }
}

/**
 * Sub-query membership test: `column IN ( SELECT ... )`. The IN twin of
 * {@link ExistsQueryStatement} — carries the tested column alongside the inner builder.
 */
@NewInstance()
export abstract class InQueryStatement extends SelectQueryStatement {
  protected _column: string;
  protected _not: boolean;

  // The OUTER query this predicate belongs to ( distinct from `_builder`, which - inherited
  // from SelectQueryStatement - is the INNER sub-select ). Needed to qualify `_column` with the
  // outer table alias, the same way InStatement's `_builder` is the outer query.
  protected _ownerBuilder: WhereBuilder<any>;

  constructor(builder: SelectQueryBuilder, column: string, not: boolean, ownerBuilder: WhereBuilder<any>) {
    super(builder);

    this._column = column || '';
    this._not = not || false;
    this.attach(ownerBuilder);
  }

  public clone(parent?: StatementParent): IQueryStatement {
    const copy = super.clone(parent) as this;
    copy.attach((parent ?? this._ownerBuilder) as WhereBuilder<any>);
    return copy;
  }

  private attach(ownerBuilder: WhereBuilder<any>): void {
    this._ownerBuilder = ownerBuilder;
    this.IsAggregate = isAggregateColumn(ownerBuilder?.Model, this._column);
  }

  /** True for `NOT ( … )` of this sub-select. */
  public get Not(): boolean {
    return this._not;
  }
}

/**
 * Membership test against a `@Set()` column — a single column holding several values
 * joined by {@link SET_DELIMITER} ( see the SetValueConverter ).
 *
 * There is no portable SQL for this. MySQL has `FIND_IN_SET`, SQLite has `instr`,
 * MSSQL has `CHARINDEX`, and the shared implementation falls back to `LIKE`. Each
 * driver therefore registers its own subclass; whatever a driver does not register
 * resolves to the portable one, which is correct everywhere and merely slower.
 *
 * The value rules below are shared because they are a property of the STORAGE
 * FORMAT, not of any dialect: a value containing the delimiter cannot be
 * represented in such a column at all, and every implementation must refuse it
 * rather than emit a query that matches neighbouring entries.
 */
@NewInstance()
export abstract class InSetStatement extends QueryStatement {
  protected _val: any[];
  protected _not: boolean;
  protected _column: string;
  protected _model?: Constructor<ModelBase>;

  constructor(column: string, val: any[], not: boolean, tableAlias: string, model?: Constructor<ModelBase>) {
    super(tableAlias);

    this._val = val || [];
    this._not = not || false;
    this._column = column || '';
    this._model = model;
    this.IsAggregate = isAggregateColumn(model, this._column);
  }

  /**
   * The values to test, as strings, after rejecting anything the storage format
   * cannot express.
   *
   * A value containing the delimiter is refused instead of being searched for:
   * `whereInSet('Role', ['admin,user'])` can only ever be a caller mistake, and
   * every implementation of this statement — `FIND_IN_SET` included — would
   * answer it by matching a row holding `admin` next to `user`.
   */
  protected values(): string[] {
    return this._val.map((v) => {
      if (v === null || v === undefined) {
        throw new InvalidArgument(`set membership value cannot be null or undefined ( column ${this._column} )`);
      }

      const value = String(v);

      if (value.includes(SET_DELIMITER)) {
        throw new InvalidArgument(`set membership value "${value}" contains the set delimiter "${SET_DELIMITER}" and cannot be stored in, or matched against, column ${this._column}`);
      }

      return value;
    });
  }

  /**
   * Joins the per-value expressions into one statement.
   *
   * Negation is per value and AND-ed: "in none of these", which is the mirror of
   * the OR-ed positive form.
   */
  protected combine(expressions: string[]): string {
    if (expressions.length === 0) {
      // An empty value list matches nothing, and its negation matches
      // everything. Spelled out so the caller gets a valid query rather than an
      // empty parenthesis the driver rejects.
      return this._not ? '(1 = 1)' : '(1 = 0)';
    }

    return this._not ? `(${expressions.map((e) => `NOT ${e}`).join(' AND ')})` : `(${expressions.join(' OR ')})`;
  }
}

/**
 * `column` begins with a prefix taken literally: no character of it is a wildcard. Each dialect registers its own
 * form, and with it whether case variants match.
 */
@NewInstance()
export abstract class StartsWithStatement extends QueryStatement {
  protected _column: string;
  protected _prefix: string;
  protected _model?: Constructor<ModelBase>;

  constructor(column: string, prefix: string, tableAlias: string, model?: Constructor<ModelBase>) {
    super(tableAlias);

    this._column = column || '';
    this._prefix = prefix;
    this._model = model;
    this.IsAggregate = isAggregateColumn(model, this._column);
  }

  protected prefix(): string {
    if (typeof this._prefix !== 'string') {
      throw new InvalidArgument(`whereStartsWith(${this._column}) takes a string prefix, got ${this._prefix === null ? 'null' : typeof this._prefix}`);
    }

    return this._prefix;
  }
}

/**
 * `column = value` byte for byte. MySQL's and SQL Server's `=` ignore trailing spaces even on a binary collation, so
 * each dialect adds its `SqlExpressions.equalsExactly()` beside the plain equality, which stays for the index seek.
 */
@NewInstance()
export abstract class ExactlyStatement extends QueryStatement {
  protected _column: string;
  protected _value: string;
  protected _model?: Constructor<ModelBase>;

  constructor(column: string, value: string, tableAlias: string, model?: Constructor<ModelBase>) {
    super(tableAlias);

    this._column = column || '';
    this._value = value;
    this._model = model;
    this.IsAggregate = isAggregateColumn(model, this._column);
  }

  protected value(): string {
    if (typeof this._value !== 'string') {
      throw new InvalidArgument(`whereExactly(${this._column}) takes a string value, got ${this._value === null ? 'null' : typeof this._value}`);
    }

    return this._value;
  }
}

/**
 * `column` holds a datetime the driver reads back as a valid date; NULL does not. Each dialect writes its
 * `SqlExpressions.readableDatetime()`, which names the stored values its converter cannot read.
 */
@NewInstance()
export abstract class ReadableDatetimeStatement extends QueryStatement {
  protected _column: string;
  protected _model?: Constructor<ModelBase>;

  constructor(column: string, tableAlias: string, model?: Constructor<ModelBase>) {
    super(tableAlias);

    this._column = column || '';
    this._model = model;
    this.IsAggregate = isAggregateColumn(model, this._column);
  }
}

/**
 * Delimiter a `@Set()` column is stored with. Must agree with the SetValueConverter,
 * which joins on it.
 */
export const SET_DELIMITER = ',';

/**
 * Escape character for the LIKE patterns of the portable membership test.
 *
 * NOT a backslash: MySQL treats a backslash as an escape inside string literals of
 * its own, so `ESCAPE '\'` is a syntax error there and `ESCAPE '\\'` means something
 * different again depending on `NO_BACKSLASH_ESCAPES`. A character with no special
 * meaning in any of the three dialects avoids the whole question.
 */
export const LIKE_ESCAPE_CHARACTER = '~';

/**
 * Escapes the LIKE metacharacters of a value that is going to be embedded in a
 * pattern, so a role literally named `admin_1` does not also match `adminX1`.
 */
export function escapeLikeValue(value: string): string {
  return value.replace(new RegExp(`[${LIKE_ESCAPE_CHARACTER}%_]`, 'g'), (c) => `${LIKE_ESCAPE_CHARACTER}${c}`);
}

export type LikeMatch = 'contains' | 'startsWith' | 'endsWith';

const LIKE_LITERAL = Symbol.for('@spinajs/orm:LikeLiteral');

/**
 * A `like` operand taken literally: `where('Name', 'like', LikeLiteral.contains(text))`. No character of the text is a
 * wildcard, and each dialect escapes its own. Unlike `whereStartsWith()`, the dialect's LIKE still decides whether case
 * variants match. A plain string operand stays a raw pattern.
 */
export class LikeLiteral {
  constructor(
    public readonly Text: string,
    public readonly Match: LikeMatch = 'contains',
  ) {
    if (typeof Text !== 'string') {
      throw new InvalidArgument(`LikeLiteral takes a string, got ${Text === null ? 'null' : typeof Text}`);
    }
  }

  /** `instanceof` fails for a literal from a second loaded copy of the ORM (cjs next to mjs); the registry symbol does not. */
  public static is(value: unknown): value is LikeLiteral {
    return (value as Record<symbol, unknown> | null | undefined)?.[LIKE_LITERAL] === true;
  }

  public static contains(text: string): LikeLiteral {
    return new LikeLiteral(text, 'contains');
  }

  public static startsWith(text: string): LikeLiteral {
    return new LikeLiteral(text, 'startsWith');
  }

  public static endsWith(text: string): LikeLiteral {
    return new LikeLiteral(text, 'endsWith');
  }

  /** The pattern to bind, given the text with the dialect's wildcards escaped. */
  public pattern(escaped: string): string {
    switch (this.Match) {
      case 'startsWith':
        return `${escaped}%`;
      case 'endsWith':
        return `%${escaped}`;
      default:
        return `%${escaped}%`;
    }
  }
}
Object.defineProperty(LikeLiteral.prototype, LIKE_LITERAL, { value: true });

@NewInstance()
export abstract class ColumnStatement extends QueryStatement {
  protected _column: string | RawQuery;
  protected _alias: string;
  protected _descriptor: IColumnDescriptor | undefined | null;

  constructor(column: string | RawQuery, alias: string, tableAlias: string, descriptor: IColumnDescriptor | undefined | null) {
    super(tableAlias);

    this._column = column || '';
    this._alias = alias || '';
    this._descriptor = descriptor;
  }

  public get Descriptor() {
    return this._descriptor;
  }

  public get Column() {
    return this._column;
  }

  public get Alias() {
    return this._alias;
  }

  get IsWildcard() {
    if (this._column.constructor.name === 'RawQuery') {
      return false;
    }

    return this._column && (this._column as any).trim() === '*';
  }
}

export abstract class ColumnRawStatement extends QueryStatement {
  constructor(public RawQuery: RawQuery) {
    super();
  }
}

/** A where-group selected as a column: `CASE WHEN <group> THEN 1 ELSE 0 END AS alias`. */
@NewInstance()
export abstract class ColumnConditionStatement extends QueryStatement {
  protected _builder: WhereBuilder<any>;
  protected _alias: string;

  constructor(builder: WhereBuilder<any>, alias: string) {
    super();
    this._builder = builder;
    this._alias = alias;
  }

  public get Alias(): string {
    return this._alias;
  }

  public get TableAlias(): string {
    return super.TableAlias;
  }

  public set TableAlias(alias: string) {
    super.TableAlias = alias;
    // The nested builder reads its parent's alias live; a group a belongs-to populate merged in reads the relation's.
    if (this._builder.TableAlias === alias) {
      this._builder.Statements.forEach((s) => (s.TableAlias = alias));
    }
  }

  public nested(): readonly IQueryStatement[] {
    return this._builder.Statements;
  }

  public clone(parent?: StatementParent): IQueryStatement {
    const copy = this.copy();
    copy._builder = this._builder.clone((parent ?? this._builder.Parent ?? this._builder) as WhereBuilder<any>);
    return copy;
  }
}

@NewInstance()
export abstract class ColumnMethodStatement extends ColumnStatement {
  protected _method: ColumnMethods;

  constructor(column: string | RawQuery, method: ColumnMethods, alias: string, tableAlias: string) {
    super(column, alias, tableAlias, undefined);
    this._method = method;
  }
}
