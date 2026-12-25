import { ORM_DB_VALUE_CONVERTERS, IQueryStatement, JoinMethod, LazyQueryStatement, QueryBuilder, SelectQueryBuilder, WhereBuilder, ModelBase, SqlOperator, BetweenStatement, JoinStatement, ColumnStatement, ColumnRawStatement, InStatement, InQueryStatement, InSetStatement, StartsWithStatement, ExactlyStatement, ReadableDatetimeStatement, IQueryStatementResult, RawQueryStatement, WhereStatement, ExistsQueryStatement, ColumnMethodStatement, WhereQueryStatement, WithRecursiveStatement, GroupByStatement, RawQuery, DateWrapper, DateTimeWrapper, TextWrapper, Wrap, ColumnCompareStatement, ColumnConditionStatement, IWhereBuilder, OuterColumn, outerBuilder, qualifierOf, queryOf, WrapStatement, ValueConverter, extractModelDescriptor, escapeLikeValue, IdentifierQuoter, LIKE_ESCAPE_CHARACTER, SET_DELIMITER, IJoinStatementOptions, OrmDriver, ConcatExpression, SqlExpressions, LikeLiteral, IJoinBuilder, confinesEveryLevel, SessionSettingStatement, RoleMembershipStatement, PolicyExistsStatement, RelationType } from '@spinajs/orm';
/* eslint-disable prettier/prettier */
import type { ISelectQueryBuilder, JoinMiddlewareLists } from '@spinajs/orm';
import { SqlWhereCompiler } from './compilers.js';
import { Autoinject, Constructor, IContainer, NewInstance } from '@spinajs/di';
import { isNullOrWhitespace } from '@spinajs/util';

import { InvalidArgument, NotSupported } from '@spinajs/exceptions';

/**
 * Exported so driver packages can wrap a column exactly the way the shared
 * statements do — a driver writing its own dialect statement must not have to
 * re-derive alias rules. Quoting itself comes from the driver's own
 * {@link IdentifierQuoter}, which is why it is a parameter rather than an import.
 */
export function _columnWrap(quoter: IdentifierQuoter, column: string, tableAlias: string | undefined, isAggregate?: boolean): string {
  if (tableAlias && !isAggregate) {
    return `${quoter.quote(tableAlias)}.${quoter.quote(column)}`;
  }

  return quoter.quote(column);
}


/**
 * Copies the injected quoter onto a hand-constructed clone.
 *
 * `clone()` builds statements with `new`, which bypasses the container — so property
 * injection never runs on a clone and `this.Quoter` would be undefined the moment the
 * cloned statement compiled. Every clone of a statement that quotes anything goes
 * through here.
 */
function _carryQuoter<T extends { Quoter: IdentifierQuoter }>(clone: T, source: { Quoter: IdentifierQuoter }): T {
  clone.Quoter = source.Quoter;
  return clone;
}

/**
 * The `clone(parent?)` contract, and which statements below participate in it.
 *
 * A statement that holds a live reference to a BUILDER must rebind that reference to the
 * builder it is handed. `SelectQueryBuilder.clone()` and `WhereBuilder.clone()` pass the new
 * builder to every statement they copy, precisely so the copies stop pointing at the original.
 * `SelectQueryBuilder.clone()` passes none to a statement merged in from another builder ( a
 * nested relation query ), which keeps reading that builder's alias.
 * Anything that reads `builder.TableAlias` at BUILD time and kept the original produced SQL
 * naming an alias the cloned query never declares.
 *
 * Rebinding statements: {@link SqlWhereStatement} (`_builder`), {@link SqlInStatement}
 * (`_builder`), {@link SqlJoinStatement} (`_options.builder`), {@link SqlWhereQueryStatement}
 * (nested where-builder), {@link SqlExistsQueryStatement} (sub-select correlation),
 * {@link SqlInQueryStatement} (sub-select correlation and `_ownerBuilder`), {@link SqlColumnCompareStatement} (`_builder`), {@link SqlColumnConditionStatement} (nested where-builder),
 * {@link SqlLazyQueryStatement} (deferred evaluation context) and
 * {@link SqlWithRecursiveStatement} (`_query`, the owning query).
 *
 * Statements that deliberately do NOT rebind — {@link SqlBetweenStatement},
 * {@link SqlGroupByStatement}, {@link SqlColumnStatement}, {@link SqlColumnMethodStatement},
 * {@link SqlInSetStatement} (and its per-driver subclasses), {@link SqlRawStatement},
 * {@link SqlColumnRawStatement} — hold no builder at all. They carry the table alias as a
 * VALUE, snapshotted when they were created; `SelectQueryBuilder.setAlias()` re-stamps that
 * value on every statement of the builder that owns them, so a clone follows its own builder's
 * alias without needing a reference to it.
 */

@NewInstance()
export class SqlRawStatement extends RawQueryStatement {
  public clone(): SqlRawStatement {
    return new SqlRawStatement(this._query, this._bindings);
  }

  public build(): IQueryStatementResult {
    return {
      Bindings: this._bindings,
      Statements: [`${this._query}`],
    };
  }
}

@NewInstance()
export class SqlLazyQueryStatement extends LazyQueryStatement {

  /**
   * REBINDS to the builder it is handed — the deferred callback is evaluated against
   * `this.context`, so a clone that kept the source builder would resolve its aliases (and,
   * for a correlated EXISTS, its whole correlation) against the query it was cloned from.
   */
  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): SqlLazyQueryStatement {
    return new SqlLazyQueryStatement(this.callback, parent ?? this.context);
  }

  build(): IQueryStatementResult {
    // A hook that groups the conditions of a query moves this statement into a where group, and a clone of the query
    // then binds it to the copy of that group: the callback still belongs to the query the group is part of.
    const owner = queryOf(this.context as IWhereBuilder<any>);
    if (!(owner instanceof SelectQueryBuilder)) {
      return this.buildInGroup();
    }

    const context = owner.clone();

    // Propagate the alias ONLY when there is one. `SelectQueryBuilder.setAlias()` cannot express
    // "no alias": a blank argument means "generate one", and it SYNTHESISES
    // `<sep><table><sep>`. Calling it unconditionally therefore invented an alias for every
    // deferred statement on a query that never declared one (`SELECT * FROM t`), and the callback
    // below then qualified its columns against a name the FROM clause does not introduce -
    // `Unknown column '$t$.col' in 'where clause'`.
    //
    // Skipping the call loses nothing: `clone()` above already copies `_tableAlias`, and the only
    // other thing `setAlias` does is re-stamp the alias onto existing statements - which are all
    // cleared one line below, before the callback adds any.
    const alias = owner.TableAlias;
    if (!isNullOrWhitespace(alias)) {
      context.setAlias(alias);
    }

    // The correlation link is what tells the callback which OUTER query to correlate against.
    // `clone()` above already copies it, but `setAlias()` does not, and a context built from a
    // builder that was never a sub-query has none — restate it so it can never be lost here.
    context.correlateWith(owner.CorrelationSource);

    context.clearColumns().clearGroupBy().clearJoins().clearWhere();

    this.callback?.call(context);

    if (context.Statements.some((s) => 'IsAggregate' in s && s.IsAggregate === true)) {
      throw new InvalidArgument('a Lazy where callback cannot add an aggregate column condition: HAVING takes only conditions written on the query itself');
    }

    const inner = new SqlWhereCompiler().where(context);
    if (!inner.expression) {
      return { Bindings: [], Statements: [] };
    }

    return {
      Bindings: inner.bindings,
      Statements: [context.Statements.length > 1 ? `( ${inner.expression} )` : inner.expression],
    };
  }

  /**
   * An update or a delete has no select to clone (its `clone()` builds a bare where-builder without a parent): the
   * callback writes its conditions into a group of the builder the statement sits in, as `where(function)` does.
   */
  private buildInGroup(): IQueryStatementResult {
    const group = new WhereBuilder<unknown>(this.context as WhereBuilder<unknown>);
    this.callback?.call(group);

    // An update or a delete has no HAVING, and a callback that adds nothing would leave it with fewer conditions than it was written with.
    if (group.Statements.some((s) => 'IsAggregate' in s && s.IsAggregate === true)) {
      throw new InvalidArgument('a Lazy where callback of an update or a delete cannot add an aggregate column condition');
    }

    const inner = new SqlWhereCompiler().where(group);
    if (!inner.expression) {
      throw new InvalidArgument('a Lazy where callback of an update or a delete added no condition');
    }

    return {
      Bindings: inner.bindings,
      Statements: [group.Statements.length > 1 ? `( ${inner.expression} )` : inner.expression],
    };
  }
}

/** A selected column's name in the anchor's output; undefined when only its SQL text knows it. */
function _outputName(column: IQueryStatement): string | undefined {
  if (column instanceof ColumnConditionStatement) return column.Alias;
  if (column instanceof ColumnStatement && typeof column.Column === 'string' && !column.IsWildcard) return column.Alias || column.Column;
  return undefined;
}

/** Join text the compiler wrote from quoted identifiers; unlike a caller's `RawQuery` it does not mark the compile as holding raw SQL. */
class CompiledJoinText extends RawQuery {
  constructor(private readonly text: string) {
    super(text);
  }

  get Query(): string {
    return this.text;
  }
}

@NewInstance()
export class SqlWithRecursiveStatement extends WithRecursiveStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  /**
   * REBINDS to the builder it is handed. `_query` is the OWNING query — `withRecursive()`
   * passes `this` — and `build()` compiles it. A clone that kept the source query compiled the
   * CTE of the query it was cloned from.
   */
  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): SqlWithRecursiveStatement {
    return _carryQuoter(new SqlWithRecursiveStatement(this.container, this._name, (parent as SelectQueryBuilder) ?? this._query, this._rcKeyName, this._pkName), this);
  }

  public build(): IQueryStatementResult {
    // `clearRecursive()` on both clones is what stops this from recursing forever. `clone()`
    // carries `_cteStatement` over, so a clone compiled here would re-enter the recursive
    // compiler, which clones again — toDB -> compile -> recursive -> build -> toDB, until the
    // stack ran out. The anchor and recursive members of a CTE are plain SELECTs by
    // definition; neither may carry the CTE that contains it.
    const initialQuery = this._query.clone().clearRecursive().clearJoins().toDB();

    // Raw join text, because a table join prefixes its target with the connection's database or
    // schema, and a qualified `recursive_cte` names a base table the server does not have.
    //
    // The ON clause matches the CHILD's foreign key against the PARENT row already in the CTE,
    // `category.parent_id = cte.Id`; the other way round walks towards ancestors, the opposite of
    // what a `@Recursive() @HasMany` relation means.
    const q = (identifier: string) => this.Quoter.quote(identifier);
    // The caller's where picks the anchor rows and must not stop the walk, so it is cleared; a row filter a middleware
    // marked and the soft-delete and archive filters createQuery added say which rows exist at all, so they confine
    // every level of the walk.
    const recursiveMember = this._query.clone().clearRecursive();
    const visibility = recursiveMember.Statements.filter((s) => confinesEveryLevel(s, this._query.Model));
    recursiveMember.clearWhere().Statements.push(...visibility);
    recursiveMember.setAlias('$recursive$');
    const joinStmt = this.container.resolve(JoinStatement, [
      {
        builder: recursiveMember,
        method: JoinMethod.RECURSIVE,
        query: new CompiledJoinText(`${q('recursive_cte')} as ${q('$recursive_cte$')} ON ${q('$recursive$')}.${q(this._rcKeyName)} = ${q('$recursive_cte$')}.${q(this._pkName)}`),
      },
    ]);
    recursiveMember.JoinStatements.push(joinStmt);
    // With no selected column a bare `*` would also return the CTE's columns from the join, and a
    // UNION ALL needs both members to have the anchor's columns.
    if (recursiveMember.getColumns().length === 0) {
      recursiveMember.select('*');
    }
    const additionalQuery = recursiveMember.toDB();
    const names = this._query.getColumns().map(_outputName);
    // Without a list the CTE takes the anchor's output names: a raw column names itself only in its SQL, and `*` names none.
    const cte_columns = names.every((n): n is string => n !== undefined) ? names.map((n) => this.Quoter.quote(n)).join(',') : '';

    return {
      Bindings: initialQuery.bindings!.concat(additionalQuery.bindings!),
      Statements: [cte_columns, initialQuery.expression!, additionalQuery.expression!],
    };
  }
}

@NewInstance()
export class SqlBetweenStatement extends BetweenStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public clone(): SqlBetweenStatement {
    return _carryQuoter(new SqlBetweenStatement(this._column, this._val, this._not, this._tableAlias!, this._conversion), this);
  }

  public build(): IQueryStatementResult {
    const exprr = this._not ? 'NOT BETWEEN' : 'BETWEEN';
    // As buildRange() of where(column, 'between', ...): the declared converter of a model column, else the value's class.
    const convert = this._conversion && columnValueConverter(this._conversion.container, this._conversion.model, this._column);

    return {
      Bindings: convert ? this._val.map((bound) => (bound instanceof ModelBase ? primaryKeyOf(bound) : convert(bound))) : this._val,
      Statements: [`${_columnWrap(this.Quoter, this._column, this._tableAlias, this.IsAggregate)} ${exprr} ? AND ?`],
    };
  }
}

@NewInstance()
export class SqlGroupByStatement extends GroupByStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public clone(): SqlGroupByStatement {
    return _carryQuoter(new SqlGroupByStatement(this._expr, this.TableAlias), this);
  }

  build(): IQueryStatementResult {
    if (this._expr instanceof RawQuery) {
      return {
        Bindings: this._expr.Bindings ?? [],
        Statements: [`${this._expr.Query}`],
      };
    } else {
      return {
        Bindings: [],
        Statements: [this.Quoter.quote(this._expr)],
      };
    }
  }
}

@NewInstance()
export class SqlWhereStatement extends WhereStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;


  /**
   * REBINDS to the builder it is handed.
   *
   * `build()` reads `this._builder.TableAlias`, and a query's alias is usually assigned AFTER
   * the query was cloned ( `populate()` calls `setAlias()` ). Keeping the source builder here
   * therefore made the clone emit the alias of the query it was cloned from — an alias the
   * clone's own FROM never declares — and the database answered "Unknown column
   * '$Model$.column' in 'where clause'".
   */
  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(_builder?: T): SqlWhereStatement {
    return _carryQuoter(
      new (this.constructor as new (column: string | Wrap, operator: SqlOperator, value: any, builder: WhereBuilder<unknown>) => SqlWhereStatement)(this._column, this._operator, this._value, (_builder ?? this._builder) as WhereBuilder<unknown>),
      this,
    );
  }

  /** The text of a {@link LikeLiteral} with every wildcard of this dialect's LIKE escaped. */
  protected escapeLike(text: string): string {
    return escapeLikeValue(text);
  }

  public build(): IQueryStatementResult {
    const isNullableQuery = this._operator === SqlOperator.NOT_NULL || this._operator === SqlOperator.NULL;
    const literal = LikeLiteral.is(this._value) ? this._value : null;
    const binding = isNullableQuery ? '' : literal ? ` ? ESCAPE '${LIKE_ESCAPE_CHARACTER}'` : ' ?';
    const value = literal ? literal.pattern(this.escapeLike(literal.Text)) : this._value;
    let column = this._column;
    let val = value;
    if (this._model) {
      const desc = extractModelDescriptor(this._model);
      const rel = desc!.Relations.get(column as string);
      if (rel) {
        column = rel.ForeignKey;
      }
    }

    if (this._value instanceof RawQuery) {
      const target = column instanceof Wrap ? this._container.resolve<WrapStatement>(column.Wrapper, [column.Column, this._builder.TableAlias]).wrap() : _columnWrap(this.Quoter, column, this._builder.TableAlias, this.IsAggregate);
      return {
        Bindings: [...this._value.Bindings],
        Statements: [`${target} ${this._operator.toUpperCase()} ${this._value.Query}`],
      };
    }

    const op = String(this._operator).toLowerCase();
    if (op === String(SqlOperator.BETWEEN) || op === String(SqlOperator.NOT_BETWEEN)) {
      return this.buildRange(column);
    }

    if (column instanceof Wrap) {
      const wrapper = this._container.resolve<WrapStatement>(column.Wrapper, [column.Column, this._builder.TableAlias]);
      column = wrapper.wrap();
    } else {
      val = columnValueConverter(this._container, this._model, column)(val instanceof ModelBase ? comparedKeyOf(val, this._model, column) : val);

      column = _columnWrap(this.Quoter, column, this._builder.TableAlias, this.IsAggregate);
    }

    return {
      Bindings: isNullableQuery ? [] : [val],
      Statements: [`${column} ${this._operator.toUpperCase()}${binding}`],
    };
  }

  protected buildRange(column: string | Wrap): IQueryStatementResult {
    const target = column instanceof Wrap ? this._container.resolve<WrapStatement>(column.Wrapper, [column.Column, this._builder.TableAlias]).wrap() : _columnWrap(this.Quoter, column, this._builder.TableAlias, this.IsAggregate);
    const convert = columnValueConverter(this._container, this._model, this._column);

    return {
      Bindings: (this._value as unknown[]).map((bound) => (bound instanceof ModelBase ? primaryKeyOf(bound) : convert(bound))),
      Statements: [`${target} ${this._operator.toUpperCase()} ? AND ?`],
    };
  }
}

/** What `model` stands for in a comparison with `column`: the value the belongs-to on that column to its class joins on, else its primary key. */
function comparedKeyOf(model: ModelBase, owner: Constructor<ModelBase> | undefined, column: string): unknown {
  const relations = owner ? extractModelDescriptor(owner)?.Relations.values() : undefined;
  const joined = [...(relations ?? [])].find((r) => r.Type === RelationType.One && r.ForeignKey === column && model instanceof r.TargetModel)?.PrimaryKey;
  if (!joined || model.PrimaryKeyName.includes(joined)) {
    return primaryKeyOf(model);
  }

  const key: unknown = Reflect.get(model, joined);
  if (key === null || key === undefined) {
    throw new InvalidArgument(`cannot use model ${model.constructor.name} as a where value of ${column}: it has no value in ${joined}, the column the relation joins on`);
  }
  return key;
}

function primaryKeyOf(model: ModelBase): unknown {
  // A composite key unwraps to a tuple, which would bind an array into a single `?`.
  const pk = model.PrimaryKeyValue;
  if (Array.isArray(pk)) {
    throw new InvalidArgument(`cannot use model ${model.constructor.name} as a where value: it has a composite primary key (${model.PrimaryKeyName.join(', ')}). Compare the key columns explicitly.`);
  }
  return pk;
}

/**
 * The conversion `where()`, `whereIn()` and BETWEEN apply to each value compared with `column`: the model's declared
 * converter with its options, else one chosen by the value's class. Both are given the column's descriptor.
 */
function columnValueConverter(container: IContainer, model: Constructor<ModelBase> | undefined, column: string | Wrap): (value: unknown) => unknown {
  const descriptor = model ? extractModelDescriptor(model) : undefined;
  // A wrapped column is compared as the wrapper's type, not the column's.
  const name = typeof column === 'string' ? column : undefined;
  const columnDescriptor = name === undefined ? undefined : descriptor?.Columns.find((c) => c.Name === name);
  const declared = name === undefined ? undefined : descriptor?.Converters.get(name);

  if (declared) {
    const converter = container.resolve<ValueConverter>(declared.Class);
    return (value): unknown => converter.toDB(value, null as any, columnDescriptor as any, declared.Options);
  }

  const converters = container.get(ORM_DB_VALUE_CONVERTERS);
  if (!converters) {
    return (value) => value;
  }

  const byClass = new Map<string, ValueConverter>();
  return (value): unknown => {
    const type = value !== null && value !== undefined ? value.constructor.name : undefined;
    if (!type || !converters.has(type)) {
      return value;
    }

    if (!byClass.has(type)) {
      byClass.set(type, container.resolve<ValueConverter>(converters.get(type)!));
    }
    return byClass.get(type)!.toDB(value, null as any, columnDescriptor as any, null);
  };
}

/**
 * `left <op> right` over two columns. Each side is qualified by its query's alias, or by the table
 * without one: in a correlated sub-query an unqualified name could bind to the inner table. An `outer()`
 * side is resolved at build time through the correlation source, which a clone's EXISTS / IN rebinds.
 * A `concat()` right side joins its columns, qualified the same way, and its values bound in order.
 */
@NewInstance()
export class SqlColumnCompareStatement extends ColumnCompareStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): SqlColumnCompareStatement {
    return _carryQuoter(new SqlColumnCompareStatement(this._left, this._operator, this._right, (parent ?? this._builder) as WhereBuilder<any>), this);
  }

  public build(): IQueryStatementResult {
    const right = this._right instanceof ConcatExpression ? this.concatenation(this._right) : { sql: this.operand(this._right), bindings: [] };

    return {
      Bindings: right.bindings,
      Statements: [`${this.side(this._left, this._builder)} ${this._operator.toUpperCase()} ${right.sql}`],
    };
  }

  private operand(column: string | Wrap | OuterColumn): string {
    return column instanceof OuterColumn ? this.side(column.Column, outerBuilder(this._builder, column.Levels)) : this.side(column, this._builder);
  }

  private concatenation(expression: ConcatExpression): { sql: string; bindings: unknown[] } {
    const bindings: unknown[] = [];
    const parts = expression.Parts.map((part) => {
      if (part instanceof OuterColumn || part instanceof Wrap) {
        return this.operand(part);
      }

      bindings.push(part);
      return '?';
    });

    return { sql: this._builder.Container.resolve(SqlExpressions).concat(...parts), bindings };
  }

  private side(column: string | Wrap, builder: IWhereBuilder<any>): string {
    const qualifier = qualifierOf(builder);
    if (column instanceof Wrap) {
      return this._builder.Container.resolve<WrapStatement>(column.Wrapper, [column.Column, qualifier]).wrap();
    }

    return _columnWrap(this.Quoter, column, qualifier);
  }
}

@NewInstance()
export class SqlJoinStatement extends JoinStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): IQueryStatement {
    // `this.constructor`, so a dialect subclass clones as itself, not as the MySQL spelling
    const ctor = this.constructor as new (options: IJoinStatementOptions) => SqlJoinStatement;
    // The callbacks ran and merged when the join was made; the copy takes a copy of the builder they filled instead.
    const copy = new ctor({
      ...this._options,
      builder: (parent as SelectQueryBuilder) ?? this._options.builder,
      callback: undefined,
      queryCallback: undefined,
    });
    if (this._whereBuilder !== undefined) {
      copy._whereBuilder = this._whereBuilder.clone();
    }
    return _carryQuoter(copy, this);
  }

  /**
   * Conditions appended to ON keep their own AND/OR connectors and are bracketed, so an OR
   * among them cannot escape the key match: `pk = fk AND ( a ) OR b`. A query callback adds
   * statements next to the callback's group, and raw text (a raw where, a raw value, a lazy
   * fragment) can carry a bare OR. Only a single group, which brackets itself, is left as is.
   */
  protected onConditions(statements: IQueryStatement[], bindings: unknown[]): string {
    const compiled = new SqlWhereCompiler().where({ Statements: statements });
    if (!compiled.expression) {
      return '';
    }

    bindings.push(...compiled.bindings);

    const conditions = (statements as WhereStatement[]).filter((x) => !x.IsAggregate);
    const selfBracketed = conditions.length === 1 && WhereQueryStatement.isGroup(conditions[0]);
    return selfBracketed ? ` AND ${compiled.expression}` : ` AND ( ${compiled.expression} )`;
  }

  /**
   * What a joined table name is prefixed with; the database here, a dialect may name a schema or nothing. `executing` is
   * the connection the statement runs on, when it is known.
   */
  protected tableQualifier(driver: OrmDriver, _executing?: OrmDriver): string | undefined {
    return driver.Options.Database;
  }

  /**
   * A source or joined table as the statement names it; a dialect whose qualified name has more parts overrides this.
   * `executing` is the connection the statement runs on, when it is known.
   */
  protected qualifiedTable(driver: OrmDriver, table: string, executing?: OrmDriver): string {
    const qualifier = this.tableQualifier(driver, executing);
    return qualifier ? `${this.Quoter.quote(qualifier)}.${this.Quoter.quote(table)}` : this.Quoter.quote(table);
  }

  /**
   * `$table$`, unless a join of the query already uses that name: a self join names its side `$Model$`, and SQLite (SQL
   * Server and MySQL too, on a case-insensitive setup) reads `$folder$` and `$Folder$` as one alias.
   */
  protected sourceAlias(builder: ISelectQueryBuilder, separator: string | undefined): string {
    const taken = new Set(builder.JoinStatements.flatMap((j) => (j instanceof JoinStatement && j.Joined.alias !== undefined ? [j.Joined.alias.toLowerCase()] : [])));
    let alias = `${separator}${builder.Table}${separator}`;
    for (let n = 1; taken.has(alias.toLowerCase()); n++) {
      alias = `${separator}${builder.Table}_${n}${separator}`;
    }
    return alias;
  }

  public build(into?: IJoinBuilder, lists?: JoinMiddlewareLists): IQueryStatementResult {
    const method = this._options.method === JoinMethod.RECURSIVE ? JoinMethod.INNER : this._options.method ?? JoinMethod.LEFT;

    if (this._options.query) {
      return {
        Bindings: this._options.query.Bindings ?? [],
        Statements: [`${method} ${this._options.query.Query}`],
      };
    }

    const sourceModel = this._options.sourceModel ? extractModelDescriptor(this._options.sourceModel) : null;
    const joinModel = this._options.joinModel ? extractModelDescriptor(this._options.joinModel) : null;
    const sourceModelDriver = sourceModel ? sourceModel.Driver : this._options.builder ? this._options.builder.Driver : null;
    const joinModelDriver = !joinModel ? this._options.joinTableDriver : joinModel.Driver;

    if (!sourceModelDriver) {
      throw new InvalidArgument(`Cannot determine source model driver. Please provide sourceModel or use builder with defined model/table`);
    }

    if (!joinModelDriver) {
      throw new InvalidArgument(`Cannot determine join model driver. Please provide joinModel or use joinTableDriver option`);
    }

    if (sourceModelDriver.constructor.name !== joinModelDriver.constructor.name) {
      throw new InvalidArgument(`Cannot join models with different drivers. Source model ${sourceModel?.Name} uses ${sourceModelDriver.constructor.name} driver, while join model ${joinModel?.Name} uses ${joinModelDriver.constructor.name} driver.`);
    }

    /**
     * Set owner table alias if not set
     * To avoid errors of NON_UNIQUE columns in joins
     */
    const builder = this._options.builder;
    if (builder && !builder.TableAlias) {
      builder.setAlias(this.sourceAlias(builder, sourceModelDriver.Options.AliasSeparator));
    }

    const sourceTableAlias = builder?.TableAlias;
    const joinTableAlias = this._options.joinTableAlias ? this._options.joinTableAlias : `${joinModelDriver.Options.AliasSeparator}${joinModel?.Name}${joinModelDriver.Options.AliasSeparator}`;

    let sourceTable = sourceModel ? sourceModel.TableName : this._options.builder ? this._options.builder.Table : null;
    let joinTable = joinModel ? joinModel.TableName : this._options.joinTable;

    if (this._whereBuilder) {
      this._whereBuilder.setAlias(joinTableAlias);
    }

    if (!sourceTable) {
      throw new InvalidArgument(`Cannot determine source table for join. Please provide sourceModel or use builder with defined model/table`);
    }

    if (!joinTable) {
      throw new InvalidArgument(`Cannot determine join table for join. Please provide joinModel or use joinTable option`);
    }

    const joinedTable = joinTable;

    if (sourceTableAlias) {
      sourceTable = `${this.qualifiedTable(sourceModelDriver, sourceTable, this._options.builder?.Driver)} as ${this.Quoter.quote(sourceTableAlias)}`;
    }

    if (joinTableAlias) {
      joinTable = `${this.qualifiedTable(joinModelDriver, joinTable, this._options.builder?.Driver)} as ${this.Quoter.quote(joinTableAlias)}`;
    }

    const primaryKey = `${this.Quoter.quote(sourceTableAlias ?? sourceTable)}.${this.Quoter.quote(this._options.sourceTablePrimaryKey as string)}`;
    const foreignKey = `${this.Quoter.quote(joinTableAlias ?? joinTable)}.${this.Quoter.quote(this._options.joinTableForeignKey as string)}`;

    // Conditions supplied via the join callback (e.g. `.leftJoin(rel, b => b.where('Key', 'x'))`)
    // belong in the JOIN's ON clause, not the main WHERE — otherwise an outer
    // join is silently narrowed to an inner one. We compile the join sub-builder's
    // WHERE statements here and append them to ON (the constructor intentionally
    // does NOT merge these into the main builder; see JoinStatement above).
    let onExpression = `${primaryKey} = ${foreignKey}`;
    const onBindings: unknown[] = [];

    // Joins from a populate callback ride INSIDE this join's parens:
    // `LEFT JOIN ( client AS $Client$ INNER JOIN scope AS $Client.TestScope$ ON ... ) ON ...`.
    // Nested text precedes the outer ON, so its bindings go first.
    const nestedBindings: unknown[] = [];
    let nestedSql = '';
    if (this._options.nestedJoins) {
      const parts: string[] = [];
      this._options.nestedJoins.forEach((j) => {
        const r = j instanceof JoinStatement ? j.build(into, lists) : j.build();
        parts.push(...r.Statements);
        if (Array.isArray(r.Bindings)) {
          nestedBindings.push(...r.Bindings);
        }
      });
      if (parts.length > 0) {
        nestedSql = ` ${parts.join(' ')}`;
      }
    }

    if (this._whereBuilder) {
      onExpression += this.onConditions(this._whereBuilder.Statements, onBindings);
    }

    // whereOnJoin() conditions from a populated relation - appended to ON
    // so the outer join semantics are preserved
    if (this._options.onStatements) {
      onExpression += this.onConditions(this._options.onStatements, onBindings);
    }

    // Asked on every build: what a query middleware requires of this join depends on the context of the run.
    if (into?.joinConditions) {
      const required = into.joinConditions({ table: joinedTable, alias: joinTableAlias, model: this._options.joinModel, method, relation: this._options.relation }, lists);
      if (required.length > 0) {
        onExpression += this.onConditions(required, onBindings);
      }
    }

    return {
      Bindings: [...nestedBindings, ...onBindings],
      Statements: [nestedSql ? `${method} (${joinTable}${nestedSql}) ON ${onExpression}` : `${method} ${joinTable} ON ${onExpression}`],
    };
  }
}

@NewInstance()
export class SqlInStatement extends InStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  /** Lists longer than this are bound as one parameter by a dialect that overrides {@link listExpression}. */
  protected listThreshold = 1000;

  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): IQueryStatement {
    const Statement = this.constructor as typeof SqlInStatement;
    return _carryQuoter(new Statement(this._column, this._val, this._not, (parent ?? this._builder) as SelectQueryBuilder), this);
  }

  public build(): IQueryStatementResult {
    const column = this._column instanceof Wrap ? this._builder.Container.resolve<WrapStatement>(this._column.Wrapper, [this._column.Column, this._builder.TableAlias]).wrap() : _columnWrap(this.Quoter, this._column, this._builder.TableAlias, this.IsAggregate);

    // `IN ()` is a syntax error, so degenerate to a constant predicate with the same meaning:
    // nothing can be in an empty set, and everything is outside of it.
    if (this._val.length === 0) {
      return {
        Bindings: [],
        Statements: [this._not ? '1 = 1' : '1 = 0'],
      };
    }

    const convert = this.valueConverter();
    const values = this._val.map((v) => convert(v));
    const single = values.length > this.listThreshold && values.every(isListScalar) ? this.listExpression(column) : null;

    if (single !== null) {
      return {
        Bindings: [this.listBinding(values)],
        Statements: [single],
      };
    }

    return {
      Bindings: values,
      Statements: [`${column} ${this._not ? 'NOT IN' : 'IN'} (${values.map(() => '?').join(',')})`],
    };
  }

  /**
   * The predicate for a list bound as ONE parameter, or `null` to keep `IN (?, ...)`. There is no
   * portable spelling, so only dialects override it.
   */
  protected listExpression(_column: string): string | null {
    return null;
  }

  protected listBinding(values: unknown[]): unknown {
    return JSON.stringify(values);
  }

  /** Resolves the conversion `where()` applies once per column: the model's declared converter with its options, else one chosen by the value's class. */
  protected valueConverter(): (value: unknown) => unknown {
    return columnValueConverter(this._builder.Container, this._builder.Model, this._column);
  }
}

/** What survives a JSON array round trip unchanged, so a dialect can read it back as a bound list. */
function isListScalar(value: unknown): boolean {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

/**
 * Portable membership test against a delimited `@Set()` column.
 *
 * Plain equality plus three LIKE patterns — value alone, first, last, in the middle —
 * so it needs no dialect function and no string concatenation operator ( `||` on
 * SQLite, `+` on MSSQL, `CONCAT()` on MySQL: there is no spelling all three accept ).
 * Every driver that ships with spinajs replaces this with its native form; this is
 * what an unknown driver gets, and it is correct rather than fast.
 *
 * This used to emit `FIND_IN_SET`, which exists only in MySQL — on SQLite and MSSQL
 * every `whereInSet` ( and therefore every `withRole` ) died with "no such function"
 * at query time.
 */
@NewInstance()
export class SqlInSetStatement extends InSetStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  build(): IQueryStatementResult {
    const column = _columnWrap(this.Quoter, this._column, this._tableAlias, this.IsAggregate);
    const bindings: string[] = [];

    const expressions = this.values().map((value) => {
      const pattern = escapeLikeValue(value);

      // exact ( the column holds this value alone ), first, last, middle
      bindings.push(value, `${pattern}${SET_DELIMITER}%`, `%${SET_DELIMITER}${pattern}`, `%${SET_DELIMITER}${pattern}${SET_DELIMITER}%`);

      const like = `${column} LIKE ? ESCAPE '${LIKE_ESCAPE_CHARACTER}'`;
      return `(${column} = ? OR ${like} OR ${like} OR ${like})`;
    });

    return {
      Bindings: bindings,
      Statements: [this.combine(expressions)],
    };
  }

  public clone(): IQueryStatement {
    return _carryQuoter(new SqlInSetStatement(this._column, this._val, this._not, this._tableAlias!, this._model), this);
  }
}

/** `col LIKE 'prefix%' ESCAPE '~'`; the dialect's LIKE decides whether case variants match. */
@NewInstance()
export class SqlStartsWithStatement extends StartsWithStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public build(): IQueryStatementResult {
    return {
      Bindings: [`${this.pattern()}%`],
      Statements: [`${_columnWrap(this.Quoter, this._column, this._tableAlias, this.IsAggregate)} LIKE ? ESCAPE '${LIKE_ESCAPE_CHARACTER}'`],
    };
  }

  /** The prefix with every wildcard of this dialect's LIKE escaped. */
  protected pattern(): string {
    return escapeLikeValue(this.prefix());
  }

  public clone(): IQueryStatement {
    return _carryQuoter(new (this.constructor as new (column: string, prefix: string, tableAlias: string, model?: Constructor<ModelBase>) => SqlStartsWithStatement)(this._column, this._prefix, this._tableAlias!, this._model), this);
  }
}

/** `(col = ? AND <equalsExactly>)`: the plain equality seeks an index on `col`, the dialect's exact one decides. */
@NewInstance()
export class SqlExactlyStatement extends ExactlyStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  @Autoinject(SqlExpressions)
  public Expressions: SqlExpressions;

  public build(): IQueryStatementResult {
    const value = this.value();
    const column = _columnWrap(this.Quoter, this._column, this._tableAlias, this.IsAggregate);
    const exact = this.Expressions.equalsExactly(column, { sql: '?', bindings: [value] });

    return {
      Bindings: [value, ...exact.bindings],
      Statements: [`(${column} = ? AND ${exact.sql})`],
    };
  }

  public clone(): IQueryStatement {
    const clone = _carryQuoter(new (this.constructor as new (column: string, value: string, tableAlias: string, model?: Constructor<ModelBase>) => SqlExactlyStatement)(this._column, this._value, this._tableAlias!, this._model), this);
    clone.Expressions = this.Expressions;
    return clone;
  }
}

@NewInstance()
export class SqlReadableDatetimeStatement extends ReadableDatetimeStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  @Autoinject(SqlExpressions)
  public Expressions: SqlExpressions;

  public build(): IQueryStatementResult {
    return {
      Bindings: [],
      Statements: [this.Expressions.readableDatetime(_columnWrap(this.Quoter, this._column, this._tableAlias, this.IsAggregate))],
    };
  }

  public clone(): IQueryStatement {
    const clone = _carryQuoter(new SqlReadableDatetimeStatement(this._column, this._tableAlias!, this._model), this);
    clone.Expressions = this.Expressions;
    return clone;
  }
}

@NewInstance()
export class SqlColumnStatement extends ColumnStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public clone(): SqlColumnStatement {
    return _carryQuoter(new SqlColumnStatement(this._column, this._alias, this._tableAlias!, this.Descriptor), this);
  }

  public build(): IQueryStatementResult {
    let exprr = '';

    if (this.IsWildcard) {
      exprr = '*';
    } else {
      exprr = this.Quoter.quote(this._column as string);

      if (this._alias) {
        exprr += ` as ${this.Quoter.quote(this._alias)}`;
      }
    }

    if (this._tableAlias) {
      exprr = `${this.Quoter.quote(this._tableAlias)}.${exprr}`;
    }

    return {
      Bindings: [],
      Statements: [exprr],
    };
  }
}

@NewInstance()
export class SqlColumnMethodStatement extends ColumnMethodStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public clone(): SqlColumnMethodStatement {
    return _carryQuoter(new SqlColumnMethodStatement(this._column, this._method, this._alias, this._tableAlias!), this);
  }

  public build(): IQueryStatementResult {
    let _exprr = '';

    if (this.IsWildcard) {
      _exprr = `${this._method}(${this._column})`;
    } else {
      const column = this.Quoter.quote(this._column as string);
      // a joined table may have the same column (a count through belongs-to joins)
      _exprr = `${this._method}(${this._tableAlias ? `${this.Quoter.quote(this._tableAlias)}.${column}` : column})`;
    }

    if (this._alias) {
      _exprr += ` as ${this.Quoter.quote(this._alias)}`;
    }

    return {
      Bindings: [] as any[],
      Statements: [_exprr],
    };
  }
}

@NewInstance()
export abstract class SqlDateWrapper extends DateWrapper {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public wrap(): string {
    if (this._tableAlias) {
      return `DATE(${this.Quoter.quote(this._tableAlias)}.${this.Quoter.quote(this._value as string)})`;
    }

    return `DATE(${this.Quoter.quote(this._value as string)})`;
  }
}

export abstract class SqlDateTimeWrapper extends DateTimeWrapper {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public wrap(): string {
    if (this._tableAlias) {
      return `DATETIME(${this.Quoter.quote(this._tableAlias)}.${this.Quoter.quote(this._value as string)})`;
    }

    return `DATETIME(${this.Quoter.quote(this._value as string)})`;
  }
}

/** `CAST(col AS TEXT)`, which SQLite and PostgreSQL accept; MySQL and MSSQL register their own type. */
@NewInstance()
export class SqlTextWrapper extends TextWrapper {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public wrap(): string {
    return `CAST(${_columnWrap(this.Quoter, this._value as string, this._tableAlias)} AS ${this.textType()})`;
  }

  protected textType(): string {
    return 'TEXT';
  }
}

@NewInstance()
export class SqlColumnRawStatement extends ColumnRawStatement {
  public clone(): SqlColumnRawStatement {
    return new SqlColumnRawStatement(this.RawQuery);
  }

  public build(): IQueryStatementResult {
    return {
      Bindings: this.RawQuery.Bindings,
      Statements: [this.RawQuery.Query],
    };
  }
}

/** CASE WHEN, because T-SQL selects no predicate as a value; every dialect reads it as 1 or 0. */
@NewInstance()
export class SqlColumnConditionStatement extends ColumnConditionStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): SqlColumnConditionStatement {
    return _carryQuoter(new SqlColumnConditionStatement(this._builder.clone((parent ?? this._builder.Parent ?? this._builder) as any), this._alias), this);
  }

  public build(): IQueryStatementResult {
    const condition = new SqlWhereCompiler().where(this._builder);
    // An empty group is no condition: every row has it.
    const expression = condition.expression || '1 = 1';

    return {
      Bindings: condition.bindings,
      Statements: [`CASE WHEN ${expression} THEN 1 ELSE 0 END AS ${this.Quoter.quote(this._alias)}`],
    };
  }
}

@NewInstance()
export class SqlWhereQueryStatement extends WhereQueryStatement {
  /**
   * REBINDS the nested where-builder to the builder it is handed, falling back to the parent
   * the nested builder already has so a clone taken without one stays attached to something
   * ( `WhereBuilder`'s constructor dereferences its parent ).
   */
  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(_parent?: T): IQueryStatement {
    // TODO: fix this any cast !
    return new SqlWhereQueryStatement(this._builder.clone((_parent ?? this._builder.Parent ?? this._builder) as any), this._not);
  }

  public build() {
    if (this._builder.Statements.some((s) => 'IsAggregate' in s && s.IsAggregate === true)) {
      throw new InvalidArgument('a where group cannot hold an aggregate column condition: HAVING takes only conditions written on the query itself, so it would be dropped');
    }

    const _compiler = new SqlWhereCompiler();
    const _result = _compiler.where(this._builder);
    const empty = !_result.expression;

    if (this._not) {
      // An empty group is no condition, so its negation keeps no row.
      return {
        Bindings: _result.bindings,
        Statements: [empty ? '1 = 0' : `NOT ( ${_result.expression} )`],
      };
    }

    return {
      Bindings: _result.bindings,
      Statements: empty ? [] : [`( ${_result.expression} )`],
    };
  }
}

@NewInstance()
export class SqlExistsQueryStatement extends ExistsQueryStatement {
  /**
   * The sub-select is cloned ( it is owned by this statement, not shared with the outer query )
   * and then RE-CORRELATED to the builder this statement was handed.
   *
   * Re-correlating is the whole point: the sub-select's correlation predicate names the OUTER
   * query's alias, and it is emitted lazily at compile time because that alias is usually
   * assigned after the sub-query is built. Leaving the clone pointing at the source query meant
   * a cloned query's EXISTS either referenced an alias the clone never declared or — because
   * the lazy predicate was appended to the source's sub-builder rather than the clone's — was
   * dropped altogether, leaving an UNCORRELATED `EXISTS (SELECT ...)` that is true for every
   * row. That is how a cloned count query escaped an rbac `readOwn` constraint.
   */
  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(_parent?: T): IQueryStatement {
    const builder = this._builder.clone();

    if (_parent) {
      builder.correlateWith(_parent as unknown as WhereBuilder<any>);
    }

    return new SqlExistsQueryStatement(builder, this._not);
  }

  public build(): IQueryStatementResult {
    let exprr = '';
    const compiled = this._builder.toDB();

    if (this._not) {
      exprr += `NOT EXISTS ( ${compiled.expression} )`;
    } else {
      exprr += `EXISTS ( ${compiled.expression} )`;
    }

    return {
      Bindings: compiled.bindings ?? [],
      Statements: [exprr],
    };
  }
}

@NewInstance()
export class SqlInQueryStatement extends InQueryStatement {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  /**
   * Clone re-correlates the owned sub-select exactly as {@link SqlExistsQueryStatement} does,
   * and additionally rebinds `_ownerBuilder` ( the OUTER query, used to qualify `_column` ) the
   * same way {@link SqlWhereStatement} rebinds its `_builder`.
   */
  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(_parent?: T): IQueryStatement {
    const builder = this._builder.clone();

    if (_parent) {
      builder.correlateWith(_parent as unknown as WhereBuilder<any>);
    }

    return _carryQuoter(new SqlInQueryStatement(builder, this._column, this._not, (_parent ?? this._ownerBuilder) as WhereBuilder<any>), this);
  }

  public build(): IQueryStatementResult {
    const compiled = this._builder.toDB();
    const column = _columnWrap(this.Quoter, this._column, this._ownerBuilder.TableAlias, this.IsAggregate);
    const keyword = this._not ? 'NOT IN' : 'IN';

    return {
      Bindings: compiled.bindings ?? [],
      Statements: [`${column} ${keyword} ( ${compiled.expression} )`],
    };
  }
}

/** The SQL default: a dialect that cannot read session settings in SQL fails rather than drop the condition. */
@NewInstance()
export class UnsupportedSessionSettingStatement extends SessionSettingStatement {
  public build(): IQueryStatementResult {
    throw new NotSupported(`driver ${queryOf(this._builder).Driver.Options.Driver} cannot read the session setting ${this.Setting} in SQL`);
  }

  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): IQueryStatement {
    return new UnsupportedSessionSettingStatement(this.Setting, this.Match, (parent ?? this._builder) as WhereBuilder<any>);
  }
}

@NewInstance()
export class UnsupportedRoleMembershipStatement extends RoleMembershipStatement {
  public build(): IQueryStatementResult {
    throw new NotSupported(`driver ${queryOf(this._builder).Driver.Options.Driver} cannot test membership of the database role ${this.Role} in SQL`);
  }

  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): IQueryStatement {
    return new UnsupportedRoleMembershipStatement(this.Role, (parent ?? this._builder) as WhereBuilder<any>);
  }
}

@NewInstance()
export class UnsupportedPolicyExistsStatement extends PolicyExistsStatement {
  public build(): IQueryStatementResult {
    throw new NotSupported(`driver ${queryOf(this._builder).Driver.Options.Driver} has no row level security policies to read (${this.Table})`);
  }

  public clone<T extends QueryBuilder | SelectQueryBuilder | WhereBuilder<any>>(parent?: T): IQueryStatement {
    return new UnsupportedPolicyExistsStatement(this.Table, this.Filter, (parent ?? this._builder) as WhereBuilder<any>);
  }
}
