/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-empty-interface */
/* eslint-disable prettier/prettier */
import { InvalidOperation, InvalidArgument, MethodNotImplemented, NotSupported } from '@spinajs/exceptions';
import { ColumnMethodStatement, ORM_DB_VALUE_CONVERTERS, OrmException, SessionSettingsQueryBuilder, SessionSettingsQueryCompiler, LimitBuilder, DropTableQueryBuilder, AlterColumnQueryBuilder, TableCloneQueryCompiler, ColumnStatement, OnDuplicateQueryBuilder, IJoinCompiler, DeleteQueryBuilder, IColumnsBuilder, IColumnsCompiler, ICompilerOutput, ILimitBuilder, LimitQueryCompiler, IGroupByCompiler, InsertQueryBuilder, IOrderByBuilder, IWhereBuilder, IWhereCompiler, OrderByBuilder, QueryBuilder, SelectQueryBuilder, UpdateQueryBuilder, SelectQueryCompiler, TableQueryCompiler, TableQueryBuilder, ColumnQueryBuilder, ColumnQueryCompiler, RawQuery, IQueryBuilder, OrderByQueryCompiler, OnDuplicateQueryCompiler, IJoinBuilder, IndexQueryCompiler, IndexQueryBuilder, IRecursiveCompiler, IWithRecursiveBuilder, ForeignKeyBuilder, ForeignKeyQueryCompiler, IGroupByBuilder, AlterTableQueryBuilder, CloneTableQueryBuilder, AlterTableQueryCompiler, ColumnAlterationType, AlterColumnQueryCompiler, TableAliasCompiler, DropTableCompiler, ValueConverter, DropEventQueryBuilder, EventQueryBuilder, EventQueryCompiler, DropEventQueryCompiler, LiteralQuoter, WhereStatement, IHavingCompiler, LazyQueryStatement, IQueryStatement, IQueryStatementResult, WhereBoolean, RawSchemaQueryCompiler, RawSchemaQueryBuilder, DropViewQueryBuilder, DropViewCompiler, CreatePolicyCompiler, CreatePolicyQueryBuilder, DropPolicyCompiler, DropPolicyQueryBuilder, RowSecurityCompiler, RowSecurityQueryBuilder, IdentifierQuoter, CreateDatabaseCompiler, CreateDatabaseQueryBuilder, DropDatabaseCompiler, DropDatabaseQueryBuilder, SqlExpressions, extractModelDescriptor, pkColumns, pkGeneration, asExecutionBuild } from '@spinajs/orm';import { use } from 'typescript-mix';
import { NewInstance, Inject, Container, IContainer, Autoinject } from '@spinajs/di';
import _ from 'lodash';
import { escapeStringLiteral, inlineBindings } from './literals.js';
import { JoinStatement, quoterOf } from '@spinajs/orm';
import type { IColumnDescriptor, JoinMiddlewareLists, ModelBase } from '@spinajs/orm';
import type { Constructor } from '@spinajs/di';

/**
 * Central identifier escaping for the MySQL-flavoured dialect.
 *
 * Wraps a table/column/alias/schema name in backticks and escapes any embedded
 * backtick by doubling it (the MySQL rule). For a normal identifier (no special
 * characters) the output is byte-identical to the previous raw interpolation
 * (`` `${name}` ``), so existing generated SQL is unchanged; only names that
 * actually contain a backtick produce different — and now safe — output.
 *
 * NOTE: compilers and statements no longer call this. They quote through the
 * injected {@link IdentifierQuoter}, which a driver registers for its own dialect —
 * shadowing a compiler could never shadow a function it called internally, which is
 * how MSSQL ended up emitting backticks. This is kept for a DRIVER's own internal
 * SQL ( schema probes, savepoint names ), where the driver already knows its dialect.
 */
export function escapeIdentifier(name: string): string {
  return '`' + String(name).replace(/`/g, '``') + '`';
}

/**
 * Escapes a possibly schema-qualified table name, quoting each dot-separated part
 * on its own: `schema.table` becomes `` `schema`.`table` ``, not
 * `` `schema.table` `` — the latter is a single identifier and MySQL rejects it
 * with "Failed to open the referenced table".
 *
 * Needed because {@link TableQueryBuilder.references} takes the parent table as one
 * string, so cross-schema foreign keys arrive here already qualified. A dot is
 * therefore read as a qualifier separator; a table whose name genuinely contains a
 * dot cannot be expressed through that API (it never could).
 */
/**
 * Backtick quoting — MySQL's rule, which SQLite also accepts.
 *
 * Registered by the MySQL and SQLite drivers, NOT by the shared `SqlDriver`: backticks
 * are not portable ( MSSQL rejects them ), and a driver inheriting another dialect's
 * quoting silently is exactly the failure this service exists to end.
 */
@NewInstance()
export class BacktickIdentifierQuoter extends IdentifierQuoter {
  public quote(name: string): string {
    return escapeIdentifier(name);
  }
}

export function escapeQualifiedIdentifier(name: string): string {
  return String(name)
    .split('.')
    .map((part) => escapeIdentifier(part))
    .join('.');
}

@NewInstance()
export class SqlTableAliasCompiler implements TableAliasCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public compile(builder: IQueryBuilder, tbl?: string) {
    let table = '';

    if (builder.Database) {
      table += `${this.Quoter.quote(builder.Database)}.`;
    }

    table += this.Quoter.quote(tbl ? tbl : builder.Table);

    if (builder.TableAlias) {
      table += ` as ${this.Quoter.quote(builder.TableAlias)}`;
    }

    return table;
  }
}

@NewInstance()
export abstract class SqlQueryCompiler<T extends QueryBuilder> extends SelectQueryCompiler {
  constructor(protected _builder: T, protected _container: IContainer) {
    super();

    if (_builder === null || _builder === undefined) {
      throw new InvalidArgument('builder cannot be null or undefined');
    }
  }

  protected tryConvertValue(v: any) {
    let val = v;
    const converters = this._container.get(ORM_DB_VALUE_CONVERTERS);
    const converterType = v ? converters?.get(v.constructor.name) : undefined;
    if (converterType) {
      const converter = this._container.resolve<ValueConverter>(converterType);
      val = converter.toDB(val, null as any, null as any, null);
    }

    return val;
  }

  public abstract compile(): ICompilerOutput;
}

@NewInstance()
export class SqlOrderByQueryCompiler extends OrderByQueryCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  protected _builder: OrderByBuilder;

  constructor(builder: OrderByBuilder) {
    super();

    if (!builder) {
      throw new InvalidOperation('builder cannot be null or undefined');
    }

    this._builder = builder;
  }

  public compile(): ICompilerOutput {
    const sorts = this._builder.getSorts();
    let stmt = '';
    const bindings: string[] = [];

    if (sorts.length > 0) {
      stmt = ` ORDER BY ${sorts.map((s) => `${s.tableAlias ? `${this.Quoter.quote(s.tableAlias)}.` : ''}${this.Quoter.quote(s.column)} ${s.order}`).join(', ')}`;
    }

    return {
      bindings,
      expression: stmt,
    };
  }
}
@NewInstance()
export class SqlWithRecursiveCompiler implements IRecursiveCompiler {
  public recursive(builder: IWithRecursiveBuilder): ICompilerOutput {
    const statement = builder.CteRecursive!.build();

    // An empty `recursive_cte()` is a syntax error; without a list the CTE takes the anchor's columns.
    const columnList = statement.Statements[0] ? `(${statement.Statements[0]})` : '';
    let exprr = `WITH RECURSIVE recursive_cte${columnList} AS`;
    exprr += ` ( `;

    exprr += statement.Statements[1];
    exprr += ` UNION ALL `;
    exprr += statement.Statements[2];

    exprr += ` ) `;
    exprr += 'SELECT * FROM recursive_cte';

    return {
      bindings: statement.Bindings,
      expression: exprr,
    };
  }
}

@NewInstance()
export class SqlForeignKeyQueryCompiler implements ForeignKeyQueryCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  constructor(protected _builder: ForeignKeyBuilder) {
    if (!_builder) {
      throw new Error('foreign key query builder cannot be null');
    }
  }

  public compile(): ICompilerOutput {
    const exprr = `FOREIGN KEY (${this.Quoter.quote(this._builder.ForeignKeyField)}) REFERENCES ${this.Quoter.quoteQualified(this._builder.Table)}(${this.Quoter.quote(this._builder.PrimaryKey)}) ON DELETE ${this._builder.OnDeleteAction} ON UPDATE ${this._builder.OnUpdateAction}`;

    return {
      bindings: [],
      expression: exprr,
    };
  }
}

@NewInstance()
export class SqlLimitQueryCompiler extends LimitQueryCompiler {

  protected _builder: LimitBuilder<unknown>;

  constructor(builder: LimitBuilder<unknown>) {
    super();

    if (!builder) {
      throw new InvalidOperation('builder cannot be null or undefined');
    }

    this._builder = builder;
  }

  public compile(): ICompilerOutput {
    const limits = this._builder.getLimits();
    const bindings = [];
    let stmt = '';

    if ((limits.limit ?? 0) > 0) {
      stmt += ` LIMIT ?`;
      bindings.push(limits.limit);
    } else {
      if ((limits.offset ?? 0) > 0) {
        stmt += this.offsetWithoutLimit();
      }
    }

    if ((limits.offset ?? 0) > 0) {
      stmt += ` OFFSET ?`;
      bindings.push(limits.offset);
    }

    return {
      bindings,
      expression: stmt,
    };
  }

  /** What stands before `OFFSET` when there is no limit. MySQL has no bare `OFFSET`. */
  protected offsetWithoutLimit(): string {
    return ' LIMIT 18446744073709551615';
  }
}

@NewInstance()
export class SqlGroupByCompiler implements IGroupByCompiler {
  public group(builder: IGroupByBuilder): ICompilerOutput {
    const builds = builder.GroupStatements.map((x) => x.build());

    return {
      bindings: builds.flatMap((x): unknown[] => x.Bindings ?? []),
      expression: builds.length !== 0 ? ` GROUP BY ${builds.map((x) => x.Statements).join(',')}` : '',
    };
  }
}

@NewInstance()
export class SqlColumnsCompiler implements IColumnsCompiler {
  public columns(builder: IColumnsBuilder) {
    const built = builder.getColumns().map((c) => c.build());

    return {
      bindings: built.flatMap((b) => b.Bindings ?? []),
      expression: built.map((b) => b.Statements[0]).join(','),
    };
  }
}

@NewInstance()
export class SqlWhereCompiler implements IWhereCompiler {
  public where(builder: Pick<IWhereBuilder<unknown>, 'Statements'>) {
    const bindings: any[] = [];
    // Deferred statements are built first, each once: a correlated EXISTS registers its correlation from such a build.
    const deferred = new Map<IQueryStatement, IQueryStatementResult>(builder.Statements.filter((s) => s instanceof LazyQueryStatement).map((s) => [s, s.build()]));
    const built = (builder.Statements as WhereStatement[])
      .filter((s) => !s.IsAggregate)
      .map((s): IBuiltCondition => ({ boolean: s.Boolean, result: deferred.get(s) ?? s.build(), scope: s.Scope, deferred: deferred.has(s) }));

    return {
      bindings,
      expression: joinScoped(inEmitOrder(built), bindings),
    };
  }
}

interface IBuiltStatement {
  boolean: WhereBoolean;
  result: IQueryStatementResult;
  scope?: boolean;
}

/**
 * The ORM's own conditions (the soft-delete and archive scopes, a keyset page predicate, the correlation of a
 * whereExist() sub-select) are ANDed with the other
 * statements as one group, so an OR among those cannot reach past them: `<scopes> AND ( a OR b ) AND <keyset>`. The
 * marked statements after the last other one stay after the group, the rest go first. A clause without a top-level OR
 * compiles as it always did.
 */
function joinScoped(statements: IBuiltStatement[], bindings: any[]): string {
  const flatBindings: any[] = [];
  const flat = joinBuiltStatements(statements, flatBindings);
  if (!statements.some((s) => s.scope) || !hasTopLevelOr(flat)) {
    bindings.push(...flatBindings);
    return flat;
  }

  const groupBindings: any[] = [];
  const conditions = joinBuiltStatements(statements.filter((s) => !s.scope), groupBindings);
  const group: IBuiltStatement = { boolean: WhereBoolean.AND, result: { Statements: [hasTopLevelOr(conditions) ? `( ${conditions} )` : conditions], Bindings: groupBindings } };

  const last = statements.findLastIndex((s) => !s.scope);
  const before = statements.slice(0, last + 1).filter((s) => s.scope);
  const after = statements.slice(last + 1);
  const anded = (marked: IBuiltStatement[]) => marked.map((s) => ({ ...s, boolean: WhereBoolean.AND }));

  return joinBuiltStatements([...anded(before), group, ...anded(after)], bindings);
}

interface IBuiltCondition extends IBuiltStatement {
  deferred: boolean;
}

/**
 * Deferred statements have always been emitted last, and SQL-text assertions across the repository encode that; AND
 * is commutative, so an all-AND list keeps that order. With an OR the written order stands, but for a deferred
 * statement the ORM marked (a whereExist() correlation): joinScoped() ANDs it after the group either way.
 */
function inEmitOrder(built: IBuiltCondition[]): IBuiltStatement[] {
  const ored = built.slice(1).some((b) => b.boolean === WhereBoolean.OR);
  const last = (b: IBuiltCondition) => b.deferred && (!ored || b.scope === true);
  const ordered = [...built.filter((b) => !last(b)), ...built.filter(last)];

  // a leading connector is ignored where it is written; moved behind another statement it would join it
  return ored ? ordered : ordered.map((b) => ({ ...b, boolean: WhereBoolean.AND }));
}

// Quoted text, a lone quote, a parenthesis, `||`, or a word with its qualifier (`t.or` is a column, not the keyword).
const SQL_TOKENS = /'[^']*'|"[^"]*"|`[^`]*`|\[[^\]]*\]|['"`[]|[()]|\|\||\w[\w$.]*/g;
const LONE_QUOTE = /^['"`[]$/;
const OR_TOKEN = /^(x?or|\|\|)$/i;

/**
 * Whether `sql` may have an OR (XOR, MySQL's `||`) outside parentheses and quoted text. It answers yes whenever it
 * cannot rule one out: an unbalanced quote or parenthesis, a comment or a backslash counts as one.
 */
function hasTopLevelOr(sql: string): boolean {
  // comments and backslash escapes are not read: grouping costs nothing, a missed OR leaks rows
  if (/--|\/\*|#|\\/.test(sql)) return true;

  let depth = 0;
  for (const [part] of sql.matchAll(SQL_TOKENS)) {
    if (part === '(') depth++;
    if (part === ')') depth--;
    if (depth < 0 || LONE_QUOTE.test(part) || (depth === 0 && OR_TOKEN.test(part))) return true;
  }

  return depth !== 0;
}

/**
 * Joins a list of already-built where/having statements into a single SQL
 * expression, prefixing every statement after the first with its OWN boolean
 * connector. This yields correct mixed grouping such as
 * `a AND b OR c` for `where(a).where(b).orWhere(c)`, instead of applying a single
 * builder-level connector uniformly. Bindings are collected in statement order.
 */
function joinBuiltStatements(statements: IBuiltStatement[], bindings: any[]): string {
  const parts: string[] = [];

  statements.forEach(({ boolean, result }) => {
    if (Array.isArray(result.Bindings)) {
      bindings.push(...result.Bindings);
    }

    // A single statement always builds to one fragment; guard multi-fragment
    // statements by joining them with AND (they carry no per-fragment connector).
    const fragment = result.Statements.join(' AND ');
    if (fragment === '') {
      return;
    }

    if (parts.length === 0) {
      parts.push(fragment);
    } else {
      parts.push(`${(boolean ?? WhereBoolean.AND).toUpperCase()} ${fragment}`);
    }
  });

  return parts.join(' ');
}

@NewInstance()
export class SqlHavingCompiler implements IHavingCompiler {
  public having(builder: IWhereBuilder<unknown>) {
    const bindings: any[] = [];

    const aggregates = (builder.Statements as WhereStatement[]).filter((x) => x.IsAggregate).map((stmt) => ({ boolean: stmt.Boolean, result: stmt.build() }));

    return {
      bindings,
      expression: joinBuiltStatements(aggregates, bindings),
    };
  }
}

@NewInstance()
export class SqlJoinCompiler implements IJoinCompiler {
  public join(builder: IJoinBuilder) {
    const lists: JoinMiddlewareLists = new Map();
    const result = builder.JoinStatements.map((s) => (s instanceof JoinStatement ? s.build(builder, lists) : s.build()));

    return {
      bindings: _.flatMap(result, (r) => r.Bindings),
      expression: _.flatMap(result, (r) => r.Statements).join(' '),
    };
  }
}

const columnNames = (model: Constructor<ModelBase>): string[] => (extractModelDescriptor(model)?.Columns ?? []).map((c) => c.Name);

/** Why a column of the join `alias` may not be read beside the model's `own` columns, or undefined when it may. */
function joinedColumnClash(modelName: string, own: Set<string>, alias: string, joinedModel: Constructor<ModelBase> | undefined, c: ColumnStatement, column: string): string | undefined {
  // A join without a model runs no callback, so its columns come from a populate callback, and the populated
  // relation reads its columns under its own prefix anyway.
  const populated = (selected: string, read: string) => `The populated relation already reads ${read}; remove ${selected} from the populate callback`;
  if (c.IsWildcard) {
    // without a model the joined table's columns are unknown, so any column of the model may come with it
    const clashes = (joinedModel ? columnNames(joinedModel) : [...own]).filter((name) => own.has(name));
    const advice = joinedModel ? `Select each joined column under another name, such as select('${clashes[0]}', '${joinedModel.name}${clashes[0]}')` : populated(`select('*')`, 'its columns');
    return clashes.length === 0 ? undefined : `${modelName} query: the join ${alias} selects *, which brings ${clashes.join(', ')} that ${modelName} has too; the row would give ${modelName} the joined values. ${advice}`;
  }

  if (!own.has(c.Alias || column)) {
    return undefined;
  }
  const advice = joinedModel ? `Select it under another name: select('${column}', '${joinedModel.name}${column}')` : populated(c.Alias ? `select('${column}', '${c.Alias}')` : `select('${column}')`, column);
  return `${modelName} query: the join ${alias} selects ${column}${c.Alias ? ` as ${c.Alias}` : ''}, a column ${modelName} has too; the row would give ${modelName} the joined value. ${advice}`;
}

// tslint:disable-next-line
export interface SqlSelectQueryCompiler extends IWhereCompiler, IHavingCompiler, IColumnsCompiler, IJoinCompiler, IGroupByCompiler, IRecursiveCompiler { }

@NewInstance()
@Inject(Container)
export class SqlSelectQueryCompiler extends SqlQueryCompiler<SelectQueryBuilder> {
  @use(SqlWhereCompiler, SqlHavingCompiler, SqlColumnsCompiler, TableAliasCompiler, SqlJoinCompiler, SqlWithRecursiveCompiler, SqlGroupByCompiler) this: this;

  constructor(_container: IContainer, builder: SelectQueryBuilder) {
    super(builder, _container);
  }

  public compile(): ICompilerOutput {
    this._builder.Relations.forEach((r) => r.compile());

    if (this._builder.CteRecursive) {
      if (this._builder.RowLock) {
        throw new NotSupported('row locks are not supported on a recursive CTE query');
      }

      this.refuseRecursivePaging();
      this.refuseRecursiveOrdering();
      this.refuseRecursiveAggregates();
      this.refuseRecursiveJoins();

      return this.recursive(this._builder as IWithRecursiveBuilder);
    }

    // JOIN is first
    // it can change table alias eg. exists statement
    // WHERE is second becouse it can also change table alias eg. exists statement
    const join = this.join(this._builder as IJoinBuilder);
    const where = this.where(this._builder as IWhereBuilder<unknown>);
    const columns = this.select();
    const from = this.from();
    const limit = this.limit();
    const sort = this.sort();
    const having = this.having(this._builder as IWhereBuilder<unknown>);
    const group = this.group(this._builder as IGroupByBuilder);
    const lock = this._builder.RowLock ? this._container.resolve(SqlExpressions).rowLock(this._builder.RowLock) : '';

    const expression = columns.expression + ' ' + from + (join.expression ? ` ${join.expression}` : '') + (where.expression ? ` WHERE ${where.expression}` : '') + group.expression + (having.expression ? ` HAVING ${having.expression}` : '') + sort.expression + limit.expression + (lock ? ` ${lock}` : '');

    const bindings = [];
    bindings.push(...(columns.bindings ?? []));
    bindings.push(...(join.bindings ?? []));
    bindings.push(...(where.bindings ?? []));
    bindings.push(...(group.bindings ?? []));
    bindings.push(...(having.bindings ?? []));
    bindings.push(...(sort.bindings ?? []));
    bindings.push(...(limit.bindings ?? []));

    return {
      bindings,
      expression: expression.trim(),
    };
  }

  /** Checked at compile, not in take() / skip(): paging may be set before or after withRecursive() and survives clone(). */
  private refuseRecursivePaging(): void {
    const { limit = -1, offset = -1 } = this._builder.getLimits();
    if (limit > 0 || offset > 0) {
      throw new NotSupported(`paging (take / skip / first / selectCount / paginate) is not supported on a recursive CTE query of ${this._builder.Table}: filter the anchor rows instead`);
    }
  }

  private refuseRecursiveOrdering(): void {
    if (this._builder.getSorts().length > 0) {
      throw new NotSupported(`ordering (orderBy / orderByDescending / order) is not supported on a recursive CTE query of ${this._builder.Table}: sort the rows in code`);
    }
  }

  private refuseRecursiveAggregates(): void {
    const aggregate = this._builder.getColumns().some((c) => c instanceof ColumnMethodStatement);
    const having = this._builder.Statements.some((s) => 'IsAggregate' in s && s.IsAggregate === true);
    if (aggregate || this._builder.GroupStatements.length > 0 || having) {
      throw new NotSupported(`aggregates and grouping (count / min / max / sum / avg / groupBy / having) are not supported on a recursive CTE query of ${this._builder.Table}: aggregate the rows in code`);
    }
  }

  /** Reads the joins after the relations compiled, so a belongs-to populate's join is among them. */
  private refuseRecursiveJoins(): void {
    if (this._builder.JoinStatements.length > 0) {
      throw new NotSupported(`joins (innerJoin / leftJoin / rightJoin / fullOuterJoin / crossJoin / join, or a belongs-to populate) are not supported on a recursive CTE query of ${this._builder.Table}: load the joined rows with a query of their own`);
    }
  }

  protected limit() {
    const compiler = this._container.resolve<LimitQueryCompiler>(LimitQueryCompiler, [this._builder as ILimitBuilder<unknown>]);
    return compiler.compile();
  }

  protected sort() {
    const compiler = this._container.resolve<OrderByQueryCompiler>(OrderByQueryCompiler, [this._builder as IOrderByBuilder]);
    return compiler.compile();
  }

  protected select(): ICompilerOutput {
    let _stmt = 'SELECT ';

    if (this._builder.IsDistinct) {
      _stmt += 'DISTINCT ';
    }

    if (this._builder.getColumns().length === 0) {
      // `*` would add the joined tables' columns, and a model hydrated from that row takes its key from the last `Id`.
      // The join compiled first, so the alias is set.
      if (this._builder.JoinStatements.length > 0 && this._builder.Model) {
        return { expression: `${_stmt}${quoterOf(this._builder).quote(this._builder.TableAlias || this._builder.Table)}.*`, bindings: [] };
      }
      return { expression: _stmt + '*', bindings: [] };
    }

    const model = this._builder.Model;
    if (this._builder.JoinStatements.length > 0 && model) {
      this.refuseJoinedColumnsOverModel(model);
      // a raw join sets no alias, so the model's own `*` would compile bare and bring the joined columns too
      if (!this._builder.TableAlias) {
        for (const c of this._builder.getColumns()) {
          if (c instanceof ColumnStatement && c.IsWildcard && !c.TableAlias) {
            c.TableAlias = this._builder.Table;
          }
        }
      }
    }

    const columns = this.columns(this._builder);
    return { expression: _stmt + columns.expression, bindings: columns.bindings };
  }

  /**
   * A row holds one value per name, so a joined column read under a column name of the model replaces the model's
   * own value, its key too, and a write of that model then reaches another row. A column is joined when its alias is
   * a join's: the model's table can stand under another alias (a builder merged into this one).
   */
  private refuseJoinedColumnsOverModel(model: Constructor<ModelBase>): void {
    const own = new Set(columnNames(model));
    const joins = new Map(this._builder.JoinStatements.filter((j) => j instanceof JoinStatement).map((j) => [j.Joined.alias, j.Joined]));

    for (const c of this._builder.getColumns()) {
      if (!(c instanceof ColumnStatement) || c instanceof ColumnMethodStatement) {
        continue;
      }
      const joined = joins.get(c.TableAlias);
      const column = c.Column;
      const clash = joined?.alias && typeof column === 'string' ? joinedColumnClash(model.name, own, joined.alias, joined.model, c, column) : undefined;
      if (clash) {
        throw new InvalidArgument(clash);
      }
    }
  }

  protected from() {
    return 'FROM ' + this._container.resolve(TableAliasCompiler).compile(this._builder);
  }
}

// tslint:disable-next-line
export interface SqlUpdateQueryCompiler extends IWhereCompiler { }

@NewInstance()
@Inject(Container)
export class SqlUpdateQueryCompiler extends SqlQueryCompiler<UpdateQueryBuilder<unknown>> {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  @use(SqlWhereCompiler, TableAliasCompiler) this: this;

  constructor(protected _container: IContainer, builder: UpdateQueryBuilder<unknown>) {
    super(builder, _container);
  }

  /** The where compiler leaves an aggregate condition for HAVING, which an update has not: it would be dropped. */
  protected refuseAggregateConditions(): void {
    if (this._builder.Statements.some((s) => 'IsAggregate' in s && s.IsAggregate === true)) {
      throw new InvalidArgument(`update of ${this._builder.Table} cannot take an aggregate column condition: it has no HAVING`);
    }
  }

  public compile(): ICompilerOutput {
    this.refuseAggregateConditions();
    const table = this.table();
    const set = this.set();
    const where = this.where(this._builder);

    if (!where.expression) {
      throw new InvalidArgument(`update of ${this._builder.Table} has no where clause; add .where(true) to update every row`);
    }

    if (!set.expression) {
      throw new InvalidArgument(`update of ${this._builder.Table} sets no column`);
    }

    const bindings = [];
    bindings.push(...(set.bindings ?? []));
    bindings.push(...(where.bindings ?? []));

    return {
      bindings,
      expression: `${table} ${set.expression} WHERE ${where.expression}`,
    };
  }

  protected set() {
    let bindings: any[] = [];
    const exprr = [];

    for (const prop of Object.keys(this._builder.Value)) {
      const v = (this._builder.Value as never)[`${prop}`] as any;

      if (v instanceof RawQuery) {
        exprr.push(`${this.Quoter.quote(prop)} = ${v.Query}`);
        bindings.push(...v.Bindings);
        continue;
      }

      exprr.push(`${this.Quoter.quote(prop)} = ?`);

      bindings = bindings.concat(this.tryConvertValue(v));
    }

    for (const [column, by] of this._builder.Increments) {
      if (Object.prototype.hasOwnProperty.call(this._builder.Value, column)) {
        throw new InvalidArgument(`column ${column} is both set and incremented in one update`);
      }

      const quoted = this.Quoter.quote(column);
      exprr.push(`${quoted} = ${quoted} + ?`);
      bindings.push(by);
    }

    return {
      bindings,
      expression: exprr.join(','),
    };
  }

  protected table() {
    return `UPDATE ${this._container.resolve(TableAliasCompiler).compile(this._builder)} SET`;
  }
}

// tslint:disable-next-line
export interface SqlDeleteQueryCompiler extends IWhereCompiler { }

@NewInstance()
@Inject(Container)
export class SqlDeleteQueryCompiler extends SqlQueryCompiler<DeleteQueryBuilder<unknown>> {
  @use(SqlWhereCompiler, TableAliasCompiler) this: this;

  constructor(_container: IContainer, builder: DeleteQueryBuilder<unknown>) {
    super(builder, _container);
  }

  /** The where compiler leaves an aggregate condition for HAVING, which a delete has not: it would be dropped. */
  protected refuseAggregateConditions(): void {
    if (this._builder.Statements.some((s) => 'IsAggregate' in s && s.IsAggregate === true)) {
      throw new InvalidArgument(`delete of ${this._builder.Table} cannot take an aggregate column condition: it has no HAVING`);
    }
  }

  public compile() {
    this.refuseAggregateConditions();
    const _bindings = [];
    const _from = this.from();
    const _limit = this.limit();
    const _where = this.where(this._builder);

    let _expression = '';

    _expression = _from + (_where.expression ? ` WHERE ${_where.expression}` : '') + _limit.expression;

    _bindings.push(...(_where.bindings ?? []));
    _bindings.push(...(_limit.bindings ?? []));

    return {
      bindings: _bindings,
      expression: _expression.trim(),
    };
  }

  protected limit() {
    const compiler = this._container.resolve<LimitQueryCompiler>(LimitQueryCompiler, [this._builder]);
    return compiler.compile();
  }

  protected from() {
    return `DELETE FROM ${this._container.resolve(TableAliasCompiler).compile(this._builder)}`;
  }
}

@NewInstance()
export class SqlOnDuplicateQueryCompiler implements OnDuplicateQueryCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;


  protected _builder: OnDuplicateQueryBuilder;

  constructor(builder: OnDuplicateQueryBuilder) {
    this._builder = builder;
  }

  public compile() {
    const reportKey = this.reportKey();
    const { guard, columns } = this.guardedColumns();

    if (columns.length === 0) {
      return { bindings: [], expression: reportKey === undefined ? this.doNothing() : `ON DUPLICATE KEY UPDATE ${reportKey}` };
    }

    const q = (c: string) => this.Quoter.quote(c);
    const assignments = columns.map((c: string | RawQuery): string => {
      if (!_.isString(c)) {
        return c.Query;
      }
      // Reference the row being inserted via VALUES(col) instead of
      // re-binding one specific row's value. Binding `parent.Values[0]`
      // applied the FIRST row's values to every conflicting row in a
      // multi row upsert.
      return guard === undefined ? `${q(c)} = VALUES(${q(c)})` : `${q(c)} = IF(${q(guard)} = VALUES(${q(guard)}), VALUES(${q(c)}), ${q(c)})`;
    });

    // Only RawQuery update columns contribute bindings - VALUES(col) needs
    // none. flatMap keeps raw bindings flat; returning the array itself
    // nested them and shifted every following placeholder.
    const bindings = _.flatMap(columns, (c: string | RawQuery): any[] => {
      return _.isString(c) ? [] : c.Bindings ?? [];
    });

    return {
      bindings,
      expression: `ON DUPLICATE KEY UPDATE ${(reportKey === undefined ? assignments : [reportKey, ...assignments]).join(',')}`,
    };
  }

  /**
   * The columns to update, and the guard of `whenSame()`. The guard column is left out: MySQL assigns left to right, so
   * each IF() reads the stored guard only while it is unassigned.
   */
  protected guardedColumns(): { guard: string | undefined; columns: Array<string | RawQuery> } {
    const guard = this._builder.getGuard();
    const columns = this._builder.getColumnsToUpdate();
    if (guard === undefined) {
      return { guard, columns };
    }

    const parent = this._builder.getParent();
    if (columns.some((c) => !_.isString(c))) {
      throw new NotSupported(`upsert into ${parent.Table} with whenSame(${guard}) cannot keep a raw expression to the guard: name the columns to update`);
    }
    const written = parent instanceof InsertQueryBuilder && parent.getColumns().filter((c): c is ColumnStatement => c instanceof ColumnStatement).some((c) => c.Column === guard);
    if (!written) {
      throw new InvalidArgument(`upsert into ${parent.Table} with whenSame(${guard}) does not write column ${guard}, so no conflicting row could hold its value`);
    }

    return { guard, columns: columns.filter((c) => c !== guard) };
  }

  /**
   * MySQL reports the conflicting row's key only when the update changes a value. Setting the key through
   * LAST_INSERT_ID() changes nothing in the row and makes the statement report it, so a model without its key gets it.
   * Only a model's single AUTO_INCREMENT key: that is the key MySQL's insert id stands for.
   */
  protected reportKey(): string | undefined {
    const model = this._builder.getParent().Model;
    const descriptor = model === undefined ? undefined : extractModelDescriptor(model);
    if (!descriptor) {
      return undefined;
    }

    const keys = pkColumns(descriptor);
    if (keys.length !== 1 || pkGeneration(descriptor, keys[0]) !== 'auto' || descriptor.Columns.find((c) => c.Name === keys[0])?.AutoIncrement !== true) {
      return undefined;
    }

    const key = this.Quoter.quote(keys[0]);
    return `${key} = LAST_INSERT_ID(${key})`;
  }

  /**
   * An empty update list leaves a conflicting row as it is. MySQL has no ON DUPLICATE KEY form that does nothing, and
   * INSERT IGNORE would also turn the row's other errors into warnings, so a column is set to itself.
   */
  protected doNothing(): string {
    const column = this.noOpColumn();
    if (column === undefined) {
      throw new InvalidArgument('invalid column count');
    }

    const quoted = this.Quoter.quote(column);
    return `ON DUPLICATE KEY UPDATE ${quoted} = ${quoted}`;
  }

  /** The conflict column, else the first column the insert writes. */
  protected noOpColumn(): string | undefined {
    const [conflict] = this._builder.getColumn();
    if (conflict !== undefined) {
      return conflict;
    }

    const parent = this._builder.getParent();
    if (!(parent instanceof InsertQueryBuilder)) {
      return undefined;
    }

    for (const statement of parent.getColumns()) {
      if (statement instanceof ColumnStatement && typeof statement.Column === 'string') {
        return statement.Column;
      }
    }

    return undefined;
  }
}

/**
 * Upsert of the engines with `ON CONFLICT` (PostgreSQL, SQLite). `EXCLUDED` is the row being inserted, so each
 * conflicting row of a multi row upsert gets its own values.
 */
@NewInstance()
export class SqlOnConflictQueryCompiler extends SqlOnDuplicateQueryCompiler {
  public compile() {
    const parent = this._builder.getParent();
    if (this._builder.getColumn().length === 0) {
      throw new OrmException(`no unique or primary key columns defined in table ${parent.Table}`);
    }

    const { guard, columns: updates } = this.guardedColumns();
    const q = (c: string) => this.Quoter.quote(c);
    const table = q(parent.TableAlias ?? parent.Table);

    const assign = (c: string): string => (guard === undefined ? `${q(c)} = EXCLUDED.${q(c)}` : `${q(c)} = CASE WHEN ${table}.${q(guard)} = EXCLUDED.${q(guard)} THEN EXCLUDED.${q(c)} ELSE ${table}.${q(c)} END`);
    const columns = updates.map((c: string | RawQuery): string => (_.isString(c) ? assign(c) : c.Query));
    const bindings = _.flatMap(updates, (c: string | RawQuery): any[] => (_.isString(c) ? [] : c.Bindings ?? []));
    const action = columns.length === 0 ? 'DO NOTHING' : `DO UPDATE SET ${columns.join(',')}`;

    const returning = this._builder.getReturning();
    const returningExpression = returning.length === 0 ? '' : ` RETURNING ${returning[0] === '*' ? '*' : returning.map(q).join(',')}`;

    return {
      bindings,
      expression: `ON CONFLICT (${this._builder.getColumn().map(q).join(',')}) ${action}${returningExpression}`,
    };
  }
}

@NewInstance()
export class SqlIndexQueryCompiler extends IndexQueryCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  protected _builder: IndexQueryBuilder;

  constructor(builder: IndexQueryBuilder) {
    super();

    this._builder = builder;
  }

  public compile(): ICompilerOutput {
    if (this._builder.Drop) {
      return { bindings: [], expression: this._drop() };
    }

    return {
      bindings: [],
      expression: `CREATE ${this._builder.Unique ? 'UNIQUE ' : ''}INDEX ${this.Quoter.quote(this._builder.Name)} ON ${this._table()} (${this._builder.Columns.map((c) => this.Quoter.quote(c)).join(',')})${this._nullsNotDistinct()};`,
    };
  }

  /** A dialect whose profile declares `nullsNotDistinct` overrides this; elsewhere a plain index would let NULL members duplicate. */
  protected _nullsNotDistinct(): string {
    if (this._builder.NullsNotDistinct) {
      throw new NotSupported(`index ${this._builder.Name}: this dialect cannot create a unique index with NULLS NOT DISTINCT`);
    }
    return '';
  }

  /** The table as the statement names it. */
  protected _table(): string {
    return this.Quoter.quote(this._builder.Table);
  }

  /** MySQL and MSSQL name the table; dialects with schema-wide index names override. */
  protected _drop(): string {
    return `DROP INDEX ${this.Quoter.quote(this._builder.Name)} ON ${this._table()}`;
  }
}

@NewInstance()
@Inject(Container)
export class SqlInsertQueryCompiler extends SqlQueryCompiler<InsertQueryBuilder> {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  @use(TableAliasCompiler) this: this;

  constructor(_container: IContainer, builder: InsertQueryBuilder) {
    super(builder, _container);
  }

  public compile() {
    const into = this.into();
    const columns = this.columns();
    const values = this.values();
    const upsort = this.upsort();

    return {
      bindings: values.bindings.concat(upsort.bindings),
      expression: `${into} ${columns} ${values.data} ${upsort.expression}`.trim(),
    };
  }

  protected upsort() {
    const guard = this._builder.DuplicateQueryBuilder?.getGuard();
    if (this._builder.Replace && guard !== undefined) {
      throw new NotSupported(`insert into ${this._builder.Table} with orReplace() replaces a conflicting row whatever its ${guard}: whenSame() needs onDuplicate().update() without orReplace()`);
    }
    if (this._builder.Update && !this._builder.Replace) {
      return this._container.resolve(OnDuplicateQueryCompiler, [this._builder.DuplicateQueryBuilder]).compile();
    }

    return {
      bindings: [],
      expression: '',
    };
  }

  /**
   * Indices of the columns that take part in this INSERT.
   *
   * An auto increment primary key is omitted only when NO row supplies a value
   * for it. If at least one row supplies one the column stays, and the rows
   * that don't emit NULL so the engine assigns the value.
   *
   * Both {@link columns} and {@link values} MUST derive their shape from this
   * single decision - deciding per-row in one place and per-batch in the other
   * produced value tuples whose arity did not match the column list.
   */
  protected keptColumnIndices(): number[] {
    return this._builder
      .getColumns()
      .map((c, i) => ({ c, i }))
      .filter(({ c, i }) => {
        const descriptor = (c as ColumnStatement).Descriptor;
        if (descriptor && descriptor.AutoIncrement && descriptor.PrimaryKey) {
          return this._builder.Values.some((x) => x[i] !== undefined && x[i] !== null);
        }
        return true;
      })
      .map(({ i }) => i);
  }

  /**
   * What an unsupplied auto-increment primary key renders as inside a VALUES tuple.
   *
   * NULL here, because it is what MySQL and SQLite understand as "assign the key" — and
   * SQLite does not accept the DEFAULT keyword inside VALUES at all. PostgreSQL is the
   * other way around: an identity column rejects NULL and wants DEFAULT, so its driver
   * overrides this instead of re-implementing the whole values() walk.
   */
  protected autoIncrementPlaceholder(): string {
    return 'NULL';
  }

  /**
   * Whether this insert is a row of no column of a model whose every column is a key the database generates. Such a
   * row is all defaults, which the dialect spells without a column list ({@link keyOnlyColumns}, {@link keyOnlyValues}).
   * A row of no column of any other model lost its values, so it stays refused.
   */
  protected isKeyOnlyRow(): boolean {
    // Not every dialect takes an upsert clause after DEFAULT VALUES (SQLite does not).
    if (this.keptColumnIndices().length !== 0 || this._builder.Update) {
      return false;
    }

    const descriptor = this._builder.Model ? extractModelDescriptor(this._builder.Model) : null;
    if (!descriptor) {
      return false;
    }

    // Every @Primary() defaults to 'auto' generation, so only the table schema tells whether the database fills the column.
    const filledByDatabase = (c: IColumnDescriptor) => pkGeneration(descriptor, c.Name) === 'auto' && (c.AutoIncrement || (c.DefaultValue !== undefined && c.DefaultValue !== null));
    const columns = descriptor.Columns.filter((c) => !c.Virtual && !c.Ignore);
    if (columns.length === 0 || !columns.every((c) => pkColumns(descriptor).includes(c.Name) && filledByDatabase(c))) {
      return false;
    }

    // Not every dialect takes several DEFAULT VALUES rows in one statement (PostgreSQL, MSSQL and SQLite do not).
    if (this._builder.Values.length > 1) {
      throw new InvalidArgument(`an insert of ${this._builder.Values.length} rows of ${descriptor.TableName}, whose only column is a generated key, needs one statement per row: insert them one by one`);
    }

    return true;
  }

  /** The column list of a {@link isKeyOnlyRow} insert: none, as `DEFAULT VALUES` takes no list. */
  protected keyOnlyColumns(): string {
    return '';
  }

  protected keyOnlyValues(): string {
    return 'DEFAULT VALUES';
  }

  /** What a column without a value in one row renders as inside a VALUES tuple. */
  protected omittedValue(_column: ColumnStatement): string {
    return 'DEFAULT';
  }

  /** For the `compile()` of an engine that has RETURNING. Empty beside an upsert clause, which carries its own. */
  protected returning(): string {
    if (this._builder.Update || this._builder.Returning.length === 0) {
      return '';
    }

    const cols = this._builder.Returning[0] === '*' ? ['*'] : this._builder.Returning.map((c: string) => this.Quoter.quote(c));
    return ` RETURNING ${cols.join(',')}`;
  }

  protected values() {
    if (this._builder.Values.length === 0) {
      throw new InvalidArgument('values count invalid');
    }

    if (this.isKeyOnlyRow()) {
      return { bindings: [], data: this.keyOnlyValues() };
    }

    const kept = this.keptColumnIndices();
    const bindings: any[] = [];
    let data = 'VALUES ';

    data += this._builder.Values.map((val) => {
      const toInsert = kept.map((i) => {
        // eslint-disable-next-line security/detect-object-injection
        const v = val[i];
        // eslint-disable-next-line security/detect-object-injection
        const column = this._builder.getColumns()[i] as ColumnStatement;
        const descriptor = column.Descriptor;

        if (descriptor) {
          const serverDefault = v === undefined && descriptor.DefaultValue instanceof RawQuery;
          if (!descriptor.Nullable && (v === null || v === undefined) && !descriptor.AutoIncrement && !serverDefault) {
            throw new InvalidArgument(`value column ${descriptor.Name} cannot be null`);
          }

          // Auto increment PK this row does not supply — the engine assigns the value.
          if (descriptor.AutoIncrement && descriptor.PrimaryKey && (v === undefined || v === null)) {
            return this.autoIncrementPlaceholder();
          }
        }

        if (v === undefined) {
          return this.omittedValue(column);
        }

        if (v === null) {
          return 'NULL';
        }

        if (v instanceof RawQuery) {
          bindings.push(...v.Bindings);
          return v.Query;
        }

        bindings.push(this.tryConvertValue(v));
        return '?';
      });
      return `(` + toInsert.join(',') + ')';
    }).join(',');

    return {
      bindings,
      data,
    };
  }

  protected columns() {
    if (this.isKeyOnlyRow()) {
      return this.keyOnlyColumns();
    }

    const columns = this.keptColumnIndices()
      .map((i) => {
        // eslint-disable-next-line security/detect-object-injection
        return (this._builder.getColumns()[i] as ColumnStatement).Column;
      })
      .map((c) => {
        // RawQuery columns carry raw SQL and are emitted as is.
        return c instanceof RawQuery ? c.Query : this.Quoter.quote(c);
      });

    if (columns.length === 0) {
      throw new InvalidArgument('invalid column count');
    }

    return `(` + columns.join(',') + ')';
  }

  protected into() {
    return `INSERT${this._builder.Ignore ? ' IGNORE' : ''} INTO ${this._container.resolve(TableAliasCompiler).compile(this._builder)}`;
  }
}

@NewInstance()
@Inject(Container)
export class SqlDropTableQueryCompiler extends DropTableCompiler {
  constructor(protected container: Container, protected builder: DropTableQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const exists = this.builder.Exists ? ' IF EXISTS' : '';
    const exprr = `DROP TABLE${exists} ${this.container.resolve(TableAliasCompiler).compile(this.builder)}`;

    return {
      bindings: [],
      expression: exprr,
    };
  }
}

@NewInstance()
@Inject(Container)
export class SqlDropViewQueryCompiler extends DropViewCompiler {
  constructor(protected container: Container, protected builder: DropViewQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const exists = this.builder.Exists ? ' IF EXISTS' : '';
    const exprr = `DROP VIEW${exists} ${this.container.resolve(TableAliasCompiler).compile(this.builder)}`;

    return {
      bindings: [],
      expression: exprr,
    };
  }
}


/**
 * CHARACTER SET and COLLATE take a *name* - not a quotable identifier and not a bindable
 * value, no engine here accepts a placeholder in that position. Nothing is left to escape
 * with, so the name is validated instead: charset and collation names are alphanumeric
 * plus underscore in every one of these engines, and anything else is refused rather than
 * interpolated.
 */
export function assertCharsetName(name: string, clause: string): string {
  if (!/^[A-Za-z0-9_]+$/.test(name)) {
    throw new InvalidArgument(`invalid ${clause} name "${name}", only alphanumeric characters and underscore are allowed`);
  }

  return name;
}

@NewInstance()
@Inject(Container)
export class SqlCreateDatabaseQueryCompiler extends CreateDatabaseCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  constructor(protected container: Container, protected builder: CreateDatabaseQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const exists = this.builder.Exists ? ' IF NOT EXISTS' : '';
    const charset = this.builder.Charset ? ` CHARACTER SET ${assertCharsetName(this.builder.Charset, 'character set')}` : '';
    const collation = this.builder.Collation ? ` COLLATE ${assertCharsetName(this.builder.Collation, 'collation')}` : '';

    return {
      bindings: [],
      expression: `CREATE DATABASE${exists} ${this.Quoter.quote(this.builder.Name)}${charset}${collation}`,
    };
  }
}

@NewInstance()
@Inject(Container)
export class SqlDropDatabaseQueryCompiler extends DropDatabaseCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  constructor(protected container: Container, protected builder: DropDatabaseQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const exists = this.builder.Exists ? ' IF EXISTS' : '';

    return {
      bindings: [],
      expression: `DROP DATABASE${exists} ${this.Quoter.quote(this.builder.Name)}`,
    };
  }
}

export interface SqlAlterTableQueryCompiler { }

@NewInstance()
@Inject(Container)
export class SqlAlterTableQueryCompiler extends AlterTableQueryCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  constructor(protected container: Container, protected builder: AlterTableQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput[] {
    const _table = this._table();
    let _outputs: ICompilerOutput[] = [];

    if (this.builder.DroppedColumns.length !== 0) {
      _outputs = _outputs.concat(
        this.builder.DroppedColumns.map((c) => {
          return {
            bindings: [] as any[],
            expression: `${_table} DROP COLUMN ${this.Quoter.quote(c)}`,
          };
        }),
      );
    }

    if (this.builder.Columns.length !== 0) {
      _outputs = _outputs.concat(
        this.builder.Columns.map((c) => {
          // keep the compiler instance around - it carries the dialect's answer to
          // "is my expression already a complete statement ?" (see IsStandaloneStatement)
          const compiler = this.container.resolve(AlterColumnQueryCompiler, [c]);
          return { compiler, output: compiler.compile() };
        })
          // a driver may legitimately skip an alteration by compiling it to nothing.
          // emitting it anyway would yield a dangling `ALTER TABLE \`x\`` - invalid SQL.
          .filter(({ output }) => (output.expression ?? '').trim().length !== 0)
          .map(({ compiler, output }) => {
            // some dialects cannot express an alteration as a suffix of `ALTER TABLE x`
            // eg. MSSQL renames a column with `EXEC sp_rename '[t].[old]', 'new', 'COLUMN'`,
            // which is a complete statement and must be emitted verbatim.
            const standalone = (compiler as Partial<SqlAlterColumnQueryCompiler>).IsStandaloneStatement === true;

            return {
              bindings: output.bindings,
              expression: standalone ? (output.expression as string) : `${_table} ${output.expression}`,
            };
          }),
      );
    }

    // last, so every statement above still finds the table under its current name
    if (this.builder.NewTableName) {
      _outputs.push(this._renameTable());
    }

    return _outputs;
  }

  protected _renameTable(): ICompilerOutput {
    return {
      bindings: [],
      expression: `${this._table()} RENAME TO ${this.container.resolve(TableAliasCompiler).compile(this.builder, this.builder.NewTableName)}`,
    };
  }

  protected _table() {
    return `ALTER TABLE ${this.container.resolve(TableAliasCompiler).compile(this.builder)}`;
  }
}

export interface SqlTableCloneQueryCompiler { }

@NewInstance()
@Inject(Container)
export class SqlTableCloneQueryCompiler extends TableCloneQueryCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  @use(TableAliasCompiler) this: this;

  constructor(protected container: Container, protected builder: CloneTableQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput[] {
    const _tblName = this.container.resolve(TableAliasCompiler).compile(this.builder, this.builder.CloneSource);
    const _table = this._table();

    const out1: ICompilerOutput = {
      bindings: [],
      expression: `${_table} LIKE ${_tblName}`,
    };

    if (!this.builder.Shallow) {
      const filter = this.builder.Filter;
      const fOut =
        filter !== undefined
          ? asExecutionBuild(() => filter.toDB(), false)
          : {
            bindings: [],

            // if no filter is provided, copy all the data
            expression: `SELECT * FROM ${_tblName}`,
          };

      const fExprr = `INSERT INTO ${this.Quoter.quote(this.builder.Table)} ${fOut.expression}`;

      return [
        out1,
        {
          bindings: fOut.bindings,
          expression: fExprr,
        },
      ];
    }

    return [out1];
  }

  protected _table() {
    return `CREATE${this.builder.Temporary ? ' TEMPORARY ' : ' '}TABLE ${this.container.resolve(TableAliasCompiler).compile(this.builder)}`;
  }
}

export interface SqlTruncateTableQueryCompiler { }

@NewInstance()
export class SqlTruncateTableQueryCompiler extends TableQueryCompiler {
  constructor(protected container: Container, protected builder: TableQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    return {
      bindings: [],
      expression: `TRUNCATE TABLE ${this.container.resolve(TableAliasCompiler).compile(this.builder)}`,
    };
  }
}

export interface SqlTableQueryCompiler { }

@NewInstance()
@Inject(Container)
export class SqlTableQueryCompiler extends TableQueryCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  constructor(protected container: Container, protected builder: TableQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput[] {
    const _table = this._table();
    const _columns = this._columns();
    const _keys = this._foreignKeys();
    const _primaryKey = this._primaryKeys();

    return [
      {
        bindings: [],
        expression: `${_table} (${_columns} ${_primaryKey ? ',' + _primaryKey : ''} ${_keys ? ',' + _keys : ''})`,
      },
    ];
  }

  protected _columns() {
    return this.builder.Columns.map((c) => {
      return this.container.resolve(ColumnQueryCompiler, [c]).compile().expression;
    }).join(',');
  }

  protected _foreignKeys() {
    return this.builder.ForeignKeys.map((f) => {
      return this.container.resolve(ForeignKeyQueryCompiler, [f]).compile().expression;
    }).join(',');
  }

  protected _primaryKeys() {
    const _keys = this.builder.Columns.filter((x) => x.PrimaryKey)
      .map((c) => this.Quoter.quote(c.Name))
      .join(',');

    if (!_.isEmpty(_keys)) {
      return `PRIMARY KEY (${_keys})`;
    }

    return '';
  }

  protected _table() {
    return `CREATE${this.builder.Temporary ? ' TEMPORARY ' : ' '}TABLE ${this.builder.CheckExists ? 'IF NOT EXISTS ' : ''}${this.container.resolve(TableAliasCompiler).compile(this.builder)}`;
  }
}

@NewInstance()
export class SqlColumnQueryCompiler implements ColumnQueryCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;


  protected _statementsMappings = {
    set: (builder: ColumnQueryBuilder) => `SET(${builder.Args[0].map((a: string) => this.stringLiteral(a)).join(',')})`,
    string: (builder: ColumnQueryBuilder) => `VARCHAR(${builder.Args[0] ? builder.Args[0] : 255})`,
    boolean: () => `BOOLEAN`,
    float: (builder: ColumnQueryBuilder) => {
      const _precision = builder.Args[0] ? builder.Args[0] : 8;
      const _scale = builder.Args[1] ? builder.Args[1] : 2;
      return `${builder.Type.toUpperCase()}(${_precision},${_scale})`;
    },
    double: (builder: ColumnQueryBuilder) => this._statementsMappings.float(builder),
    decimal: (builder: ColumnQueryBuilder) => this._statementsMappings.float(builder),
    enum: (builder: ColumnQueryBuilder) => `${builder.Type.toUpperCase()}(${builder.Args[0].map((a: any) => this.stringLiteral(a)).join(',')})`,
    binary: (builder: ColumnQueryBuilder) => `BINARY(${builder.Args[0] ?? 255})`,
    smallint: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    tinyint: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    mediumint: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    int: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    bigint: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    tinytext: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    mediumtext: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    longtext: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    text: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    bit: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    date: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    time: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    // (3) keeps the milliseconds a JS Date carries
    dateTime: () => 'DATETIME(3)',
    timestamp: () => 'TIMESTAMP(3)',
    json: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    tinyblob: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    mediumblob: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),
    longblob: (builder: ColumnQueryBuilder) => builder.Type.toUpperCase(),

    // COLUMN ADDITIONA PROPS
    unsigned: () => 'UNSIGNED',
    charset: (name: string) => `CHARACTER SET ${this.stringLiteral(name)}`,
    collation: (name: string) => `COLLATE ${this.stringLiteral(name)}`,
    notnull: () => `NOT NULL`,
    default: () => this._defaultCompiler(),
    autoincrement: () => `AUTO_INCREMENT`,
    comment: (builder: ColumnQueryBuilder) => `COMMENT ${this.stringLiteral(builder.Comment)}`,
  };

  constructor(protected builder: ColumnQueryBuilder) {
    if (!builder) {
      throw new Error('column query builder cannot be null');
    }
  }

  public compile(): ICompilerOutput {
    const _stmt: string[] = [];

    _stmt.push(this.Quoter.quote(this.builder.Name));
    _stmt.push(this._statementsMappings[this.builder.Type](this.builder));

    if (this.builder.Unsigned) {
      _stmt.push(this._statementsMappings.unsigned());
    }
    const charset = this.charsetName();
    if (charset) {
      _stmt.push(this._statementsMappings.charset(charset));
    }
    const collation = this.collationName();
    if (collation) {
      _stmt.push(this._statementsMappings.collation(collation));
    }
    if (this.builder.NotNull) {
      _stmt.push(this._statementsMappings.notnull());
    } else {
      _stmt.push(this.explicitNull());
    }
    if (this.builder.Default) {
      _stmt.push(this._statementsMappings.default());
    }
    if (this.builder.AutoIncrement) {
      _stmt.push(this._statementsMappings.autoincrement());
    }
    if (this.builder.Comment) {
      _stmt.push(this._statementsMappings.comment(this.builder));
    }
    if (this.builder.Unique) {
      _stmt.push('UNIQUE');
    }

    return {
      bindings: [],
      expression: _stmt.filter((x) => !_.isEmpty(x)).join(' '),
    };
  }

  /** A string written into the definition: a member, a default, a comment, a character set or a collation. */
  protected stringLiteral(value: string): string {
    return `'${escapeStringLiteral(value)}'`;
  }

  /** The attribute of a column without NOT NULL; '' leaves its nullability to the database. */
  protected explicitNull(): string {
    return '';
  }

  /** `charset()`, else utf8mb4 for an exact column without a collation: its binary collation names a character set. */
  protected charsetName(): string {
    return this.builder.Charset || (this.builder.Exact && !this.builder.Collation ? 'utf8mb4' : '');
  }

  /** `collation()`, else the binary collation of the character set for an exact column. */
  protected collationName(): string {
    return this.builder.Collation || (this.builder.Exact ? `${this.charsetName()}_bin` : '');
  }

  protected _defaultCompiler() {
    let _stmt = '';

    if (_.isNil(this.builder.Default) || (_.isNil(this.builder.Default.Query) && _.isNil(this.builder.Default.Value))) {
      return _stmt;
    }

    if (_.isString(this.builder.Default.Value)) {
      _stmt = `DEFAULT ${this.stringLiteral(this.builder.Default.Value.trim())}`;
    } else if (_.isNumber(this.builder.Default.Value)) {
      _stmt = `DEFAULT ${this.builder.Default.Value}`;
    } else if (this.builder.Default.Query instanceof RawQuery) {
      _stmt = `DEFAULT ${this.builder.Default.Query.Query}`;
    }

    return _stmt;
  }
}

export interface SqlAlterColumnQueryCompiler { }

@NewInstance()
@Inject(Container)
export class SqlAlterColumnQueryCompiler extends AlterColumnQueryCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  constructor(protected container: Container, protected builder: AlterColumnQueryBuilder) {
    super();

    if (!builder) {
      throw new InvalidArgument('builder cannot be null or undefined');
    }
  }

  /**
   * Renders the column body using the DRIVER's own column compiler, resolved
   * from the container (late binding) - exactly like the CREATE TABLE path does.
   * Previously this was `super.compile()`, which statically bound every driver
   * to orm-sql's MySQL dialect.
   */
  protected _columnDefinition(): ICompilerOutput {
    return this.container.resolve<ColumnQueryCompiler>(ColumnQueryCompiler, [this.builder]).compile();
  }

  /**
   * Whether the expression produced by `compile()` is already a complete, standalone
   * statement. When true, SqlAlterTableQueryCompiler emits it verbatim instead of
   * prefixing it with `ALTER TABLE <table> `.
   *
   * Needed by dialects whose alteration is not expressible as a suffix of ALTER TABLE,
   * eg. MSSQL's `EXEC sp_rename '[t].[old]', 'new', 'COLUMN'`.
   *
   * It is read AFTER `compile()`, so a subclass may decide per `builder.AlterType`.
   * Defaults to false - MySQL (this class) always emits a suffix.
   */
  public get IsStandaloneStatement(): boolean {
    return false;
  }

  /**
   * Dialect hooks. Returning `null` means "emit no statement at all" - the
   * parent AlterTableQueryCompiler filters such columns out.
   */
  protected _add(definition: string): string | null {
    // escapeIdentifier, not raw backticks: an identifier containing a backtick would
    // otherwise terminate the quote and splice arbitrary SQL into the DDL ( A3 ).
    return `ADD ${definition} ${this.builder.AfterColumn ? `AFTER ${this.Quoter.quote(this.builder.AfterColumn)}` : ''}`;
  }

  protected _modify(definition: string): string | null {
    return `MODIFY ${definition}`;
  }

  protected _rename(): string | null {
    return `RENAME COLUMN ${this.Quoter.quote(this.builder.OldName)} TO ${this.Quoter.quote(this.builder.Name)}`;
  }

  public compile(): ICompilerOutput {
    // rename never renders a column body, so it must not resolve one
    if (this.builder.AlterType === ColumnAlterationType.Rename) {
      return {
        bindings: [],
        expression: this._rename() ?? '',
      };
    }

    const cDefinition = this._columnDefinition();
    let expression: string | null;

    switch (this.builder.AlterType) {
      case ColumnAlterationType.Add:
        expression = this._add(cDefinition.expression as string);
        break;
      case ColumnAlterationType.Modify:
        expression = this._modify(cDefinition.expression as string);
        break;
      default:
        expression = cDefinition.expression;
        break;
    }

    return {
      bindings: cDefinition.bindings,
      expression: expression ?? '',
    };
  }
}

@NewInstance()
@Inject(Container)
export class SqlEventQueryCompiler extends EventQueryCompiler {
  @Autoinject(LiteralQuoter)
  public Literals: LiteralQuoter;

  constructor(protected container: Container, protected builder: EventQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const builder = this.builder;
    const lines = [
      `CREATE EVENT${builder.IfNotExists ? ' IF NOT EXISTS' : ''} ${this.container.resolve(TableAliasCompiler).compile(builder)}`,
      `ON SCHEDULE ${this._schedule()}`,
      `ON COMPLETION ${builder.Preserve ? 'PRESERVE' : 'NOT PRESERVE'}`,
      builder.Enabled ? 'ENABLE' : 'DISABLE',
    ];

    if (builder.Comment) {
      lines.push(`COMMENT ${this.Literals.quote(builder.Comment)}`);
    }

    lines.push(`DO ${this._body()}`);

    return {
      bindings: [],
      expression: lines.join('\n'),
    };
  }

  protected _schedule(): string {
    const builder = this.builder;

    if ((builder.Starts || builder.Ends) && !builder.Every) {
      throw new InvalidOperation(`event ${builder.Table}: starts() and ends() are only valid with every()`);
    }

    if (builder.Every) {
      const starts = builder.Starts ? ` STARTS ${this.Literals.quote(builder.Starts)}` : '';
      const ends = builder.Ends ? ` ENDS ${this.Literals.quote(builder.Ends)}` : '';

      return `EVERY ${builder.Every.Value} ${builder.Every.Unit}${starts}${ends}`;
    }

    if (builder.At) {
      return `AT ${this.Literals.quote(builder.At)}`;
    }

    if (builder.FromNow) {
      return `AT CURRENT_TIMESTAMP + INTERVAL ${builder.FromNow.Value} ${builder.FromNow.Unit}`;
    }

    throw new InvalidOperation(`event ${builder.Table} has no schedule, call every(), at() or fromNow()`);
  }

  protected _body(): string {
    const statements = this.builder.Actions.flatMap((action) => this._statements(action));

    if (statements.length === 0) {
      throw new InvalidOperation(`event ${this.builder.Table} has no body, call do() first`);
    }

    if (statements.length === 1) {
      return statements[0];
    }

    const terminated = statements.map((statement) => {
      const text = statement.trimEnd();
      return text.endsWith(';') ? text : `${text};`;
    });

    return ['BEGIN', ...terminated, 'END'].join('\n');
  }

  protected _statements(action: RawQuery | QueryBuilder): string[] {
    if (action instanceof RawQuery) {
      return [inlineBindings(action.Query, action.Bindings, this.Literals)];
    }

    const compiled = asExecutionBuild(() => action.toDB(), false);
    return (Array.isArray(compiled) ? compiled : [compiled]).map((output) => inlineBindings(output.expression!, output.bindings!, this.Literals));
  }
}

@NewInstance()
@Inject(Container)
export class SqlDropEventQueryCompiler extends DropEventQueryCompiler {
  constructor(protected container: Container, protected builder: DropEventQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const exists = this.builder.Exists ? ' IF EXISTS' : '';

    return {
      bindings: [],
      expression: `DROP EVENT${exists} ${this.container.resolve(TableAliasCompiler).compile(this.builder)}`,
    };
  }
}

/** The SQL default: a clone through `CREATE TABLE ... AS SELECT` would lose the keys, constraints and defaults of the source. */
@NewInstance()
export class UnsupportedTableCloneCompiler extends TableCloneQueryCompiler {
  constructor(protected builder: CloneTableQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput[] {
    throw new MethodNotImplemented(`${this.builder.Driver.Options.Driver} has no table clone`);
  }
}

/** The SQL default, for engines with no native scheduler. */
@NewInstance()
@Inject(Container)
export class UnsupportedEventQueryCompiler extends EventQueryCompiler {
  constructor(protected container: Container, protected builder: EventQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    throw new MethodNotImplemented(`${this.builder.Driver.Options.Driver} has no native scheduled events`);
  }
}

@NewInstance()
@Inject(Container)
export class UnsupportedDropEventQueryCompiler extends DropEventQueryCompiler {
  constructor(protected container: Container, protected builder: DropEventQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    throw new MethodNotImplemented(`${this.builder.Driver.Options.Driver} has no native scheduled events`);
  }
}

/** The SQL default: a dialect that cannot set session settings fails rather than run statements without them. */
@NewInstance()
export class UnsupportedSessionSettingsCompiler extends SessionSettingsQueryCompiler {
  constructor(protected builder: SessionSettingsQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    throw new NotSupported(`driver ${this.builder.Driver.Options.Driver} has no transaction-local session settings (${Object.keys(this.builder.Settings).join(', ')})`);
  }
}

function noPolicies(builder: CreatePolicyQueryBuilder | DropPolicyQueryBuilder): NotSupported {
  return new NotSupported(`driver ${builder.Driver.Options.Driver} has no row level security policies (${builder.Name} on ${builder.Table})`);
}

@NewInstance()
export class UnsupportedCreatePolicyCompiler extends CreatePolicyCompiler {
  constructor(protected builder: CreatePolicyQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    throw noPolicies(this.builder);
  }
}

@NewInstance()
export class UnsupportedDropPolicyCompiler extends DropPolicyCompiler {
  constructor(protected builder: DropPolicyQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    throw noPolicies(this.builder);
  }
}

@NewInstance()
export class UnsupportedRowSecurityCompiler extends RowSecurityCompiler {
  constructor(protected builder: RowSecurityQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    throw new NotSupported(`driver ${this.builder.Driver.Options.Driver} has no row level security (${this.builder.Table})`);
  }
}

/**
 * Compiler for raw SQL schema queries.
 * Allows executing arbitrary SQL statements within schema context.
 */
@NewInstance()
@Inject(Container)
export class SqlRawSchemaQueryCompiler extends RawSchemaQueryCompiler {
  constructor(protected container: IContainer, protected builder: RawSchemaQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    return {
      bindings: this.builder.Bindings || [],
      expression: this.builder.Query,
    };
  }
}
