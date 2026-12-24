import _ from 'lodash';
import { NewInstance } from '@spinajs/di';
import type { Container, Constructor } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { OrmException } from '../exceptions.js';
import { WhereBoolean, SqlOperator } from '../enums.js';
import type { Op } from '../enums.js';
import { RelationType } from '../interfaces.js';
import type { IWhereBuilder, ISelectQueryBuilder, IRelationDescriptor, WhereBranch } from '../interfaces.js';
import { BetweenStatement, ExactlyStatement, ExistsQueryStatement, InQueryStatement, InSetStatement, InStatement, StartsWithStatement, RawQueryStatement, WhereQueryStatement, WhereStatement, Wrap, LazyQueryStatement, ColumnCompareStatement, SessionSettingStatement, ReadableDatetimeStatement, RoleMembershipStatement, PolicyExistsStatement } from '../statements.js';
import type { ConcatExpression, IQueryStatement, OuterColumn, PolicyFilter } from '../statements.js';
import type { ModelDataWithRelationDataSearchable, PickRelations, ScopedWhereFunction, Unbox, WhereFunction } from '../types.js';
import type { ModelBase } from '../model.js';
import { Lazy, isNullOrWhitespace } from '@spinajs/util';
import { ExistsRelationHandler } from '../existsRelationHandlers.js';
import { RawQuery } from './raw.js';
import type { QueryBuilder } from './base.js';
import { isSelectQuery } from './internal.js';
import { bindScopes } from './scopes.js';
import { extractModelDescriptor } from '../descriptor.js';

const OPERATORS: readonly string[] = Object.values(SqlOperator);

function isWhereOperator(val: unknown): val is string {
  return typeof val === 'string' && OPERATORS.includes(val.toLowerCase());
}

function isWhereFunction<T>(value: unknown): value is WhereFunction<T> {
  return typeof value === 'function';
}

const isAggregate = (statement: IQueryStatement): boolean => 'IsAggregate' in statement && statement.IsAggregate === true;

/** The select a where call was made on directly, where a relation column can populate: not a group, an update or a delete. */
function selectOf(builder: unknown): ISelectQueryBuilder | undefined {
  return isSelectQuery(builder) ? builder : undefined;
}

/** Looks a relation up the way `getRelationDescriptor()` does, ignoring letter case. */
function findRelation(model: Constructor<ModelBase> | undefined, name: string): IRelationDescriptor | undefined {
  const relations = model ? extractModelDescriptor(model)?.Relations : undefined;
  return relations ? [...relations.values()].find((r) => r.Name.toLowerCase() === name.toLowerCase()) : undefined;
}

/**
 * A to-one relation takes one object of conditions, a to-many relation a list of them; anything else stays a key
 * comparison. Query and Virtual relations have no EXISTS handler and keep the key path.
 */
function isRelatedRows(relation: IRelationDescriptor, value: unknown): value is object {
  if (relation.Type === RelationType.One) {
    return _.isPlainObject(value);
  }

  return (relation.Type === RelationType.Many || relation.Type === RelationType.ManyToMany) && Array.isArray(value);
}

/** Calls `where()` with as many arguments as the caller passed: three with an undefined value must throw, not compare (#1395). */
function forwardWhere(builder: { where(column: string, operator?: unknown, value?: unknown): unknown }, column: string, rest: unknown[]): void {
  if (rest.length < 2) {
    builder.where(column, rest[0]);
  } else {
    builder.where(column, rest[0], rest[1]);
  }
}

function isBetweenOperator(lowerCaseOperator: string): boolean {
  return lowerCaseOperator === String(SqlOperator.BETWEEN) || lowerCaseOperator === String(SqlOperator.NOT_BETWEEN);
}

function isInOperator(lowerCaseOperator: string): boolean {
  return lowerCaseOperator === String(SqlOperator.IN) || lowerCaseOperator === String(SqlOperator.NOT_IN);
}

function columnName(column: string | Wrap): string {
  return column instanceof Wrap ? column.Column : column;
}

// With an undefined value the middle argument is most likely the value of a two-argument call
// forwarded as three: it is not echoed, it may be user input.
function invalidOperator(column: unknown, operator: unknown, value: unknown): InvalidArgument {
  if (value === undefined) {
    const name = column instanceof Wrap ? column.Column : String(column);
    return new InvalidArgument(`where() on column ${name} got three arguments with an undefined value and no operator; for column = value pass two arguments`);
  }
  return new InvalidArgument(`operator ${String(operator)} is invalid`);
}

/** A RawQuery bound would be bound as an object: the statement emits a plain `?` for each member. */
function isRangePair(value: unknown): boolean {
  return Array.isArray(value) && value.length === 2 && value.every((x) => x !== null && x !== undefined && !Number.isNaN(x) && !(x instanceof RawQuery));
}

// A BetweenStatement emits `? AND ?` and binds the value as it is: it cannot splice a RawQuery, where() can.
function assertRangePair(method: string, value: unknown): void {
  if (!isRangePair(value)) {
    throw new InvalidArgument(`${method}() takes an array of exactly two values, none of them null, undefined, NaN or a RawQuery; for a raw range use where(column, 'between', RawQuery.create('? AND ?', [from, to]))`);
  }
}

@NewInstance()
export class WhereBuilder<T> implements IWhereBuilder<T> {
  protected _statements: IQueryStatement[] = [];

  protected _container: Container;

  protected _model: Constructor<ModelBase>;

  protected _parent: WhereBuilder<T>;

  protected _tableAlias: string;

  public readonly QueryScopes: unknown;

  // Initialised lazily: SelectQueryBuilder mixes these methods in, but not the fields.
  protected _adopted?: WeakSet<IQueryStatement>;

  public get TableAlias(): string {
    return this._tableAlias ?? (this._parent ? this._parent.TableAlias : undefined);
  }

  public get Model() {
    return this._model;
  }

  public get Container() {
    return this._container;
  }

  get Statements() {
    return this._statements;
  }

  constructor(parent: WhereBuilder<T>) {
    this._container = parent.Container;
    this._statements = [];
    this._model = parent.Model;
    this._parent = parent;
    bindScopes(this, parent.QueryScopes);
  }

  public clone<P extends IWhereBuilder<any>>(_parent: P): WhereBuilder<T> {
    // TODO: fix this cast
    const builder = new WhereBuilder<T>(_parent as any);

    // The model is restored BEFORE the statements are cloned, not after: a cloned
    // statement rebinds to `builder` and re-validates its column against `builder.Model`
    // ( see WhereStatement's constructor ). A nested where-builder may carry a different
    // model than the parent it is being re-attached to, and cloning it while `builder`
    // still held the parent's model made the clone throw "column X not exists in model Y".
    builder._model = this._model;

    builder._statements = this._statements.map((s) => {
      const adopted = this._adopted?.has(s) === true;
      const cloned = adopted ? s.clone() : s.clone(builder);
      // preserve the per-statement boolean connector (clone() rebuilds the
      // statement from scratch and would otherwise reset it to the AND default)
      cloned.Boolean = s.Boolean;
      cloned.Scope = s.Scope;
      if (adopted) {
        builder.adopted().add(cloned);
      }
      return cloned;
    });

    return builder;
  }

  /**
   * Appends statements built on another builder, which they keep reading (its alias, the parents `outer()`
   * walks, a `Lazy` callback's context): a clone copies them without rebinding them to the copy.
   */
  public adopt(statements: IQueryStatement[]): this {
    for (const s of statements) {
      this.adopted().add(s);
      this._statements.push(s);
    }

    return this;
  }

  private adopted(): WeakSet<IQueryStatement> {
    return (this._adopted ??= new WeakSet<IQueryStatement>());
  }

  /**
   * The builder this one is nested in, or `undefined` for a top level builder.
   *
   * Exposed so a statement that owns a nested where-builder can re-attach a clone of it to
   * the same parent when it is cloned without being handed one.
   */
  public get Parent(): IWhereBuilder<T> | undefined {
    return this._parent;
  }

  /** Whether this builder compiles to any condition: a group with nothing in it compiles to none and is dropped. */
  public hasCondition(): boolean {
    return this._statements.some((s) => !WhereQueryStatement.isGroup(s) || s.Builder.hasCondition());
  }


  /**
   * The connector belongs to the statement, so a call that pushes nothing leaves nothing behind for the next one.
   * WHERE and HAVING are separate clauses that SQL ANDs: an OR between neighbours of different clauses is refused here,
   * at the call, because a middleware may regroup the list before it is compiled.
   */
  protected pushStatement(statement: IQueryStatement, connector: WhereBoolean = WhereBoolean.AND): this {
    const previous = this._statements.at(-1);
    if (connector === WhereBoolean.OR && previous !== undefined && isAggregate(previous) !== isAggregate(statement)) {
      throw new InvalidArgument('an OR between a WHERE condition and an aggregate (HAVING) condition cannot be compiled: SQL ANDs the two clauses; write both conditions on aggregate columns, or neither');
    }

    statement.Boolean = connector;
    this._statements.push(statement);
    return this;
  }

  public when(condition: boolean, callback?: WhereFunction<T>, callbackElse?: WhereFunction<T>): this {
    if (condition) {
      if (callback) callback.call(this);
    } else if (callbackElse) {
      callbackElse.call(this);
    }
    return this;
  }

  public where(column: string | boolean | ScopedWhereFunction<T, this['QueryScopes']> | Lazy<void> | RawQuery | Wrap | Partial<ModelDataWithRelationDataSearchable<Unbox<T>>> | PickRelations<T> | null | undefined, ...rest: unknown[]): this {
    return this.addCondition(WhereBoolean.AND, column, rest);
  }

  public orWhere(column: string | boolean | ScopedWhereFunction<T, this['QueryScopes']> | Lazy<void> | RawQuery | Wrap | Partial<ModelDataWithRelationDataSearchable<Unbox<T>>> | null | undefined, ...rest: unknown[]): this {
    return this.addCondition(WhereBoolean.OR, column, rest);
  }

  public andWhere(column: string | boolean | ScopedWhereFunction<T, this['QueryScopes']> | Lazy<void> | RawQuery | Wrap | Partial<ModelDataWithRelationDataSearchable<Unbox<T>>> | null | undefined, ...rest: unknown[]): this {
    return this.addCondition(WhereBoolean.AND, column, rest);
  }

  public whereObject(obj: object): this {
    return this.addObject(WhereBoolean.AND, obj);
  }

  public whereNotNull(column: string | Wrap): this {
    return this.pushStatement(this.nullStatement(column, SqlOperator.NOT_NULL));
  }

  public whereNull(column: string | Wrap): this {
    return this.pushStatement(this.nullStatement(column, SqlOperator.NULL));
  }

  public whereNot(column: string | ScopedWhereFunction<T, this['QueryScopes']>, val?: unknown): this {
    if (isWhereFunction<T>(column)) {
      return this.pushGroup(WhereBoolean.AND, column, true);
    }

    return this.addCondition(WhereBoolean.AND, column, [SqlOperator.NOT, val]);
  }

  public orWhereNot(column: string | ScopedWhereFunction<T, this['QueryScopes']>, val?: unknown): this {
    if (isWhereFunction<T>(column)) {
      return this.pushGroup(WhereBoolean.OR, column, true);
    }

    return this.addCondition(WhereBoolean.OR, column, [SqlOperator.NOT, val]);
  }

  public whereAny(...branches: WhereBranch<T>[]): this {
    return this.addBranches(WhereBoolean.AND, WhereBoolean.OR, false, branches);
  }

  public orWhereAny(...branches: WhereBranch<T>[]): this {
    return this.addBranches(WhereBoolean.OR, WhereBoolean.OR, false, branches);
  }

  public whereAll(...branches: WhereBranch<T>[]): this {
    return this.addBranches(WhereBoolean.AND, WhereBoolean.AND, false, branches);
  }

  public orWhereAll(...branches: WhereBranch<T>[]): this {
    return this.addBranches(WhereBoolean.OR, WhereBoolean.AND, false, branches);
  }

  public whereNone(...branches: WhereBranch<T>[]): this {
    return this.addBranches(WhereBoolean.AND, WhereBoolean.OR, true, branches);
  }

  public orWhereNone(...branches: WhereBranch<T>[]): this {
    return this.addBranches(WhereBoolean.OR, WhereBoolean.OR, true, branches);
  }

  /**
   * One bracket around the branches, joined by `inner`. An OR holds for every row when a branch has no condition and
   * for none without branches; those cases push a constant, or nothing, instead of a bracket that would compile empty.
   */
  private addBranches(connector: WhereBoolean, inner: WhereBoolean, not: boolean, branches: WhereBranch<T>[]): this {
    const group = new WhereBuilder<T>(this);
    let unconditional = false;
    for (const branch of branches) {
      unconditional = !group.addBranch(inner, branch) || unconditional;
    }

    if (inner === WhereBoolean.OR && (unconditional || branches.length === 0)) {
      return unconditional === not ? this.addCondition(connector, false, []) : this;
    }

    // an empty bracket compiles to nothing but still counts as a condition for requireWhere()
    if (!group.hasCondition()) {
      return this;
    }

    return this.pushStatement(this._container.resolve<WhereQueryStatement>(WhereQueryStatement, [group, not]), connector);
  }

  /** False when the branch added no condition. */
  private addBranch(connector: WhereBoolean, branch: unknown): boolean {
    const from = this._statements.length;
    this.addCondition(connector, branch, []);
    return this._statements.slice(from).some((s) => !WhereQueryStatement.isGroup(s) || s.Builder.hasCondition());
  }

  private addCondition(connector: WhereBoolean, column: unknown, rest: unknown[]): this {
    if (column === null || (column === undefined && rest.length === 0)) {
      return this;
    }

    if (typeof column === 'string') {
      return this.addColumn(connector, column, rest);
    }

    // TRUE and FALSE are no T-SQL; a comparison of two constants is valid in every dialect.
    if (typeof column === 'boolean') {
      return this.addCondition(connector, RawQuery.create(column ? '1 = 1' : '1 = 0'), []);
    }

    if (column instanceof RawQuery) {
      // It counts as a condition (requireWhere(), hasCondition()) but compiles to none: a write, or a sub-select narrowing one, would reach every row.
      if (isNullOrWhitespace(column.Query)) {
        throw new InvalidArgument('where(): an empty raw condition narrows nothing; pass the condition, or where(true) to reach every row');
      }

      return this.pushStatement(this._container.resolve<RawQueryStatement>(RawQueryStatement, [column.Query, column.Bindings, this.TableAlias]), connector);
    }

    if (isWhereFunction<T>(column)) {
      return this.pushGroup(connector, column, false);
    }

    if (column instanceof Lazy) {
      return this.pushStatement(this._container.resolve<LazyQueryStatement>(LazyQueryStatement, [column, this]), connector);
    }

    if (column instanceof Wrap || typeof column !== 'object') {
      return this.addComparison(connector, column, rest);
    }

    return this.addObject(connector, column);
  }

  private addColumn(connector: WhereBoolean, column: string, rest: unknown[]): this {
    if (column.includes('.')) {
      return this.addRelationColumn(connector, column, rest);
    }

    const relation = this.relationNamed(column);
    if (relation !== undefined) {
      return this.addCondition(connector, relation.ForeignKey, rest);
    }

    return this.addComparison(connector, column, rest);
  }

  private relationNamed(name: string): IRelationDescriptor | undefined {
    return this._model ? extractModelDescriptor(this._model)?.Relations.get(name) : undefined;
  }

  /**
   * On a select, `where('Rel.Col', ...)` populates the relation and filters inside it, which ANDs onto the whole query;
   * that meaning is kept there. Anywhere else (an OR, a group, an update or delete, a sub-query) it is an EXISTS.
   */
  private addRelationColumn(connector: WhereBoolean, column: string, rest: unknown[]): this {
    const query = connector === WhereBoolean.AND ? selectOf(this) : undefined;
    if (query === undefined || query.CorrelationSource !== undefined) {
      return this.addRelationExists(connector, column, rest);
    }

    const dot = column.lastIndexOf('.');
    query.populate(column.slice(0, dot), function (this: IWhereBuilder<unknown>) {
      forwardWhere(this, column.slice(dot + 1), rest);
    });
    return this;
  }

  /** One EXISTS per hop; the rest of the path is a condition of the sub-query, so a longer path nests. */
  private addRelationExists(connector: WhereBoolean, column: string, rest: unknown[]): this {
    this.assertRelationPath(column);
    const dot = column.indexOf('.');
    const remainder = column.slice(dot + 1);
    return this.pushBuilt(connector, false, (group) =>
      group.whereExist(column.slice(0, dot), function (this: IWhereBuilder<unknown>) {
        forwardWhere(this, remainder, rest);
      }),
    );
  }

  /** Plan decision D8: a dotted path may not reach a table twice nor continue past a many-to-many relation. */
  private assertRelationPath(column: string): void {
    const hops = column.split('.').slice(0, -1);
    const tables = new Set<string>();
    let model: Constructor<ModelBase> | undefined = this._model;
    hops.forEach((name, i) => {
      const relation = findRelation(model, name);
      if (relation === undefined) {
        throw new InvalidArgument(`relation column ${column}: ${name} is not a relation of ${model?.name ?? 'the query'}`);
      }

      if (relation.Type === RelationType.ManyToMany && i < hops.length - 1) {
        throw new InvalidArgument(`relation column ${column} cannot continue past the many-to-many relation ${name}`);
      }

      const table = relation.TargetModel.getModelDescriptor().TableName;
      if (tables.has(table)) {
        throw new InvalidArgument(`relation column ${column} passes table ${table} twice; filter it with whereExist() on sub-queries of your own`);
      }

      tables.add(table);
      model = relation.TargetModel;
    });
  }

  /** The form is picked by how many arguments were passed: a three-argument call whose value is undefined must not turn into `column = operator`. */
  private addComparison(connector: WhereBoolean, column: unknown, rest: unknown[]): this {
    const [operator, value] = rest;
    return rest.length < 2 ? this.addEquality(connector, column, operator) : this.addOperation(connector, column, operator, value);
  }

  private addEquality(connector: WhereBoolean, column: unknown, value: unknown): this {
    if (value === undefined) {
      throw new InvalidArgument(`value cannot be undefined`);
    }

    if (Number.isNaN(value)) {
      throw new InvalidArgument(`value cannot be NaN`);
    }

    if (typeof column !== 'string' && !(column instanceof Wrap)) {
      throw new InvalidArgument(`column is not of type string or wrapped.`);
    }

    if (value === null) {
      return this.pushStatement(this.nullStatement(column, SqlOperator.NULL), connector);
    }

    return this.pushStatement(this._container.resolve<WhereStatement>(WhereStatement, [column, SqlOperator.EQ, value, this]), connector);
  }

  private addOperation(connector: WhereBoolean, column: unknown, operator: unknown, value: unknown): this {
    if (!isWhereOperator(operator)) {
      throw invalidOperator(column, operator, value);
    }

    if (typeof column !== 'string' && !(column instanceof Wrap)) {
      throw new InvalidArgument(`column is not of type string or wrapped.`);
    }

    if (value === undefined) {
      throw new InvalidArgument(`operator ${operator} cannot be used with undefined value for column ${columnName(column)}`);
    }

    if (Number.isNaN(value)) {
      throw new InvalidArgument(`value cannot be NaN`);
    }

    const op = operator.toLowerCase();
    if (value === null) {
      return this.pushStatement(this.nullStatement(column, this.nullOperator(operator, op)), connector);
    }

    if (isInOperator(op) && !(value instanceof RawQuery)) {
      // a WhereStatement would bind the whole list as one parameter
      if (!Array.isArray(value) && !isSelectQuery(value)) {
        throw new InvalidArgument(`operator ${operator} takes an array, a sub-query or a RawQuery`);
      }

      const not = op === String(SqlOperator.NOT_IN);
      return this.addIn(connector, column, value, not, not ? 'whereNotIn' : 'whereIn');
    }

    if (isBetweenOperator(op) && !(value instanceof RawQuery) && !isRangePair(value)) {
      throw new InvalidArgument(`operator ${operator} takes a RawQuery or an array of exactly two values, none of them null, undefined, NaN or a RawQuery`);
    }

    return this.pushStatement(this._container.resolve<WhereStatement>(WhereStatement, [column, operator, value, this]), connector);
  }

  /** `whereIn()` / `whereNotIn()` and the `in` operator of `where()`, with the connector of the call. */
  private addIn(connector: WhereBoolean, column: string | Wrap, val: unknown[] | ISelectQueryBuilder, not: boolean, method: string): this {
    if (isSelectQuery(val)) {
      if (column instanceof Wrap) {
        throw new InvalidArgument(`${method}(): a wrapped column takes a list of values, not a sub-query`);
      }
      this.correlateSubQuery(val, method);
      return this.pushStatement(this._container.resolve<InQueryStatement>(InQueryStatement, [val, column, not, this]), connector);
    }

    if (!Array.isArray(val)) {
      throw new InvalidArgument(`${method} value must be an array or a sub-query builder, got ${typeof val}`);
    }

    const statement = this._container.resolve<InStatement>(InStatement, [column, val, not, this]);

    // `IN ()` matches no row; compile an empty set to FALSE rather than no condition, which would match every row.
    // An aggregate column keeps its statement, which compiles the empty list to `1 = 0` in HAVING.
    if (val.length === 0 && !not && !statement.IsAggregate) {
      return this.addCondition(connector, false, []);
    }

    return this.pushStatement(statement, connector);
  }

  /** `where(col, '=', null)` is IS NULL; `where(col, '!=' or '<>', null)` is IS NOT NULL. */
  private nullOperator(operator: string, op: string): SqlOperator.NULL | SqlOperator.NOT_NULL {
    if (op === SqlOperator.EQ) {
      return SqlOperator.NULL;
    }

    if (op === SqlOperator.NOT || op === SqlOperator.NOT_2) {
      return SqlOperator.NOT_NULL;
    }

    throw new InvalidArgument(`operator ${operator} cannot be used with null value ( only =, !=, <> are allowed )`);
  }

  /** `{ a: 1, b: 2 }` is `a = 1 AND b = 2`; ORed with what precedes, those keys stay one group. */
  private addObject(connector: WhereBoolean, obj: object): this {
    const keys = Object.keys(obj);
    const entries: [string, unknown][] = Object.entries(obj).filter(([, value]) => value !== undefined);
    // Skipping every key would leave no condition: a narrowed delete or update would reach every row.
    if (keys.length > 0 && entries.length === 0) {
      throw new InvalidArgument(`where() got an object whose every key is undefined (${keys.join(', ')}); it would match every row. Leave the condition out, or pass null for IS NULL`);
    }

    if (connector === WhereBoolean.OR && entries.length > 1) {
      return this.pushBuilt(WhereBoolean.OR, false, (group) => group.addObject(WhereBoolean.AND, obj));
    }

    entries.forEach(([key, value], i) => this.addEntry(i === 0 ? connector : WhereBoolean.AND, key, value));
    return this;
  }

  private addEntry(connector: WhereBoolean, key: string, value: unknown): void {
    const relation = this.relationNamed(key);
    if (relation !== undefined && isRelatedRows(relation, value)) {
      this.addRelatedRows(connector, relation, value);
      return;
    }

    if (Array.isArray(value)) {
      // an empty list matches no row, never every row
      if (connector === WhereBoolean.OR) {
        this.pushBuilt(connector, false, (group) => group.whereIn(key, value));
      } else {
        this.whereIn(key, value);
      }
    } else if (value === null) {
      this.pushStatement(this.nullStatement(key, SqlOperator.NULL), connector);
    } else {
      this.addCondition(connector, key, [SqlOperator.EQ, value]);
    }
  }

  /** A related row matching the object exists; for a list, one matching any element. An empty list matches no row. */
  private addRelatedRows(connector: WhereBoolean, relation: IRelationDescriptor, value: object): void {
    const rows: unknown[] = Array.isArray(value) ? value : [value];
    const plain = rows.filter((row): row is object => _.isPlainObject(row));
    if (plain.length !== rows.length) {
      throw new InvalidArgument(`where(): ${relation.Name} takes objects of conditions on ${relation.TargetModel.name}`);
    }

    // a related-row object without values still means "has a related row", as `{}` does
    const conditions = plain.map((row) => _.omitBy(row, (v) => v === undefined));

    this.pushBuilt(connector, false, (group) =>
      group.whereExist(relation.Name, function (this: IWhereBuilder<unknown>) {
        if (conditions.length === 1) {
          this.whereObject(conditions[0]);
        } else {
          this.whereAny(...conditions);
        }
      }),
    );
  }

  private nullStatement(column: string | Wrap, operator: SqlOperator.NULL | SqlOperator.NOT_NULL): IQueryStatement {
    return this._container.resolve<WhereStatement>(WhereStatement, [column, operator, null, this]);
  }

  private pushGroup(connector: WhereBoolean, callback: WhereFunction<T>, not: boolean): this {
    return this.pushBuilt(connector, not, (group) => callback.call(group));
  }

  private pushBuilt(connector: WhereBoolean, not: boolean, build: (group: WhereBuilder<T>) => void): this {
    const group = new WhereBuilder<T>(this);
    build(group);
    return this.pushStatement(this._container.resolve<WhereQueryStatement>(WhereQueryStatement, [group, not]), connector);
  }

  public whereIn(column: string | Wrap, val: any[] | ISelectQueryBuilder): this {
    return this.addIn(WhereBoolean.AND, column, val, false, 'whereIn');
  }

  public whereNotIn(column: string | Wrap, val: any[] | ISelectQueryBuilder): this {
    return this.addIn(WhereBoolean.AND, column, val, true, 'whereNotIn');
  }

  public whereExist<R>(query: ISelectQueryBuilder | string, callback?: WhereFunction<R>): this {
    return this.buildExistsClause(query, false, callback);
  }

  public whereNotExists<R>(query: ISelectQueryBuilder | string, callback?: WhereFunction<R>): this {
    return this.buildExistsClause(query, true, callback);
  }

  /**
   * Shared implementation for {@link whereExist} / {@link whereNotExists}.
   *
   * For a ready sub-query it pushes an {@link ExistsQueryStatement} directly. For a relation
   * name it resolves the matching {@link ExistsRelationHandler} from the container (one per
   * {@link RelationType}) and lets it either mutate this builder or return a correlated
   * sub-query that we then wrap in EXISTS / NOT EXISTS.
   *
   * @param query relation name or a ready sub-query
   * @param negated `true` for NOT EXISTS, `false` for EXISTS
   * @param callback optional where-callback applied to the relation sub-query
   */
  protected buildExistsClause<R>(query: ISelectQueryBuilder | string, negated: boolean, callback?: WhereFunction<R>): this {
    if (typeof query !== 'string') {
      this.correlateSubQuery(query, negated ? 'whereNotExists' : 'whereExist');
      this.pushStatement(this._container.resolve<ExistsQueryStatement>(ExistsQueryStatement, [query, negated]));
      return this;
    }

    const rel = (this._model as any).getRelationDescriptor(query) as IRelationDescriptor;
    if (!rel) {
      throw new OrmException(`relation ${query} not found in model ${this.constructor.name}`);
    }

    const handlers = this._container.resolve(Array.ofType(ExistsRelationHandler));
    const handler = handlers.findLast((h) => h.Type === rel.Type);
    if (!handler) {
      throw new OrmException(`no ExistsRelationHandler registered for relation type ${rel.Type} (relation ${query} on ${this.constructor.name})`);
    }

    const subquery = handler.apply(this, rel, query, callback, negated);
    if (subquery) {
      this.pushStatement(this._container.resolve<ExistsQueryStatement>(ExistsQueryStatement, [subquery, negated]));
    }

    return this;
  }

  /**
   * outer() in the sub-query names this builder; a clone re-correlates the same way. A sub-query
   * already correlated with another query would keep answering for that one, so it is refused.
   */
  protected correlateSubQuery(query: ISelectQueryBuilder, method: string): void {
    const source = query.CorrelationSource;
    if (source === undefined) {
      query.correlateWith(this as IWhereBuilder<any>);
    } else if (queryOf(source) !== queryOf(this as IWhereBuilder<any>)) {
      throw new InvalidArgument(`${method}(): the sub-query is already correlated with another query; attach a clone() of it`);
    }
  }

  public whereBetween(column: string, val: any[]): this {
    assertRangePair('whereBetween', val);
    this.pushStatement(this._container.resolve<BetweenStatement>(BetweenStatement, [column, val, false, this.TableAlias, { container: this._container, model: this._model }]));
    return this;
  }

  public whereNotBetween(column: string, val: any[]): this {
    assertRangePair('whereNotBetween', val);
    this.pushStatement(this._container.resolve<BetweenStatement>(BetweenStatement, [column, val, true, this.TableAlias, { container: this._container, model: this._model }]));
    return this;
  }

  // conditions added in callback are join-scoped: emitted in relation JOIN ON clause
  // instead of parent WHERE when populated; on a root query act as normal WHERE
  public whereOnJoin(callback: WhereFunction<T>): this {
    const start = this._statements.length;
    callback.call(this);
    for (let i = start; i < this._statements.length; i++) {
      this._statements[i].OnJoin = true;
    }
    return this;
  }

  public whereInSet(column: string, val: any[]): this {
    this.pushStatement(this._container.resolve<InSetStatement>(InSetStatement, [column, val, false, this.TableAlias, this._model]));
    return this;
  }

  public whereNotInSet(column: string, val: any[]): this {
    this.pushStatement(this._container.resolve<InSetStatement>(InSetStatement, [column, val, true, this.TableAlias, this._model]));
    return this;
  }

  /** `column` equals, as text, one element of the JSON array of strings in the transaction-local session setting `setting`; wrap a non-text column with `Wrapper.Text()`. */
  public whereInSessionList(column: string | Wrap, setting: string): this {
    return this.pushStatement(this._container.resolve<SessionSettingStatement>(SessionSettingStatement, [setting, { kind: 'list', column }, this]));
  }

  /** The columns equal, as text, the fields of one object of the JSON array in `setting`; `where` names field values that object must have. */
  public whereInSessionRecords(fields: Readonly<Record<string, string | Wrap>>, setting: string, where: Readonly<Record<string, string>> = {}): this {
    return this.pushStatement(this._container.resolve<SessionSettingStatement>(SessionSettingStatement, [setting, { kind: 'records', fields, where }, this]));
  }

  /** The text of the transaction-local session setting `setting` is `value`. */
  public whereSessionSetting(setting: string, value: string): this {
    return this.pushStatement(this._container.resolve<SessionSettingStatement>(SessionSettingStatement, [setting, { kind: 'equals', value }, this]));
  }

  /** `column` equals the text of the transaction-local session setting `setting`; an unset or empty setting matches no row. */
  public whereColumnIsSessionSetting(column: string | Wrap, setting: string): this {
    return this.pushStatement(this._container.resolve<SessionSettingStatement>(SessionSettingStatement, [setting, { kind: 'column', column }, this]));
  }

  /** The database user running the statement is a member of `role`, directly or through other roles. */
  public whereMemberOfRole(role: string): this {
    return this.pushStatement(this._container.resolve<RoleMembershipStatement>(RoleMembershipStatement, [role, this]));
  }

  /** `table` has a row level security policy that `filter` keeps; `whereNot()` around it asks for none. */
  public wherePolicyExists(table: string, filter: PolicyFilter = {}): this {
    return this.pushStatement(this._container.resolve<PolicyExistsStatement>(PolicyExistsStatement, [table, filter, this]));
  }

  public whereColumn(left: string | Wrap, operator: Op, right: string | Wrap | OuterColumn | ConcatExpression): this {
    if (!isWhereOperator(operator)) {
      throw new InvalidArgument(`operator ${String(operator)} is invalid`);
    }

    return this.pushStatement(this._container.resolve<ColumnCompareStatement>(ColumnCompareStatement, [left, operator, right, this]));
  }

  public whereStartsWith(column: string, prefix: string): this {
    this.pushStatement(this._container.resolve<StartsWithStatement>(StartsWithStatement, [column, prefix, this.TableAlias, this._model]));
    return this;
  }

  public whereExactly(column: string, value: string): this {
    return this.pushStatement(this._container.resolve<ExactlyStatement>(ExactlyStatement, [column, value, this.TableAlias, this._model]));
  }

  public whereReadableDatetime(column: string): this {
    return this.pushStatement(this._container.resolve<ReadableDatetimeStatement>(ReadableDatetimeStatement, [column, this.TableAlias, this._model]));
  }

  public clearWhere() {
    this._statements = [];
    return this;
  }
}

/** The query a where-builder belongs to: the parents of a nested group end at it. */
export function queryOf(builder: IWhereBuilder<any>): QueryBuilder {
  let current: unknown = builder;
  while (current instanceof WhereBuilder && current.Parent !== undefined) {
    current = current.Parent;
  }

  return current as QueryBuilder;
}

/** What a column of `builder` is qualified with: its query's alias, else the table. */
export function qualifierOf(builder: IWhereBuilder<any>): string {
  const query = queryOf(builder);
  return query.TableAlias || query.Table;
}

/** The builder that `outer(column, levels)` names, seen from a statement of `builder`. */
export function outerBuilder(builder: IWhereBuilder<any>, levels: number): IWhereBuilder<any> {
  let target = builder;
  for (let level = 1; level <= levels; level++) {
    const source = (queryOf(target) as unknown as { CorrelationSource?: IWhereBuilder<any> }).CorrelationSource;
    if (!source) {
      throw new InvalidOperation(`outer(): the query is not a sub-query ${level} level(s) deep; attach it with whereExist() or whereIn()`);
    }
    target = source;
  }

  return target;
}
