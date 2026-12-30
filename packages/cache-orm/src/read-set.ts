import { isDefined, isNullOrWhitespace, unique } from '@spinajs/util';
import { BelongsToRecursiveRelation, BelongsToRelation, BetweenStatement, ColumnCompareStatement, ColumnConditionStatement, ColumnStatement, ExactlyStatement, extractModelDescriptor, GroupByStatement, InSetStatement, InStatement, JoinStatement, ManyToManyRelation, OneToManyRelation, pkColumns, RawQuery, RawQueryStatement, SqlOperator, StartsWithStatement, WhereBoolean, WhereQueryStatement, WhereStatement } from '@spinajs/orm';
import type { IOrmRelation, IQueryStatement, SelectQueryBuilder } from '@spinajs/orm';
import { tagValue } from './tag-value.js';

/** One table a select reads, and how narrowly. */
export interface TableRead {
  readonly table: string;
  readonly kind: 'row' | 'part' | 'any';
  /** `row`: the primary key texts the statement is restricted to. */
  readonly keys?: readonly string[];
  /** `part`: the column of the top-level `AND` term the statement is restricted by. */
  readonly column?: string;
  /** `part`: the texts that column is restricted to. */
  readonly values?: readonly string[];
}

export interface ReadSet {
  readonly tables: readonly TableRead[];
  /** The statement holds something whose reads cannot be described: a raw fragment, a sub-select, a CTE, a lazy statement or a relation callback. */
  readonly opaque: boolean;
}

export interface ReadSetOptions {
  /** The columns of `table` a `part` read may name; every column when this is absent or answers undefined. */
  readonly partitions?: (table: string) => readonly string[] | undefined;
  /** Top-level statements to leave out: the filters a source described (`BuilderContext.principalReads`). */
  readonly ignore?: readonly IQueryStatement[];
}

/** What `where(true)`, `where(false)` and `whereIn(column, [])` compile to. */
const CONSTANT_CONDITIONS: readonly string[] = ['1 = 1', '1 = 0'];

/** The tables the select reads, and how narrowly, from the compiled builder; `opaque` when that cannot be told. */
export function readSet(query: SelectQueryBuilder, options: ReadSetOptions = {}): ReadSet {
  // Compiling turns a populated to-one relation into a join; inside an execution it returns the kept compilation.
  query.toDB();

  const ignored = new Set(options.ignore ?? []);
  const statements = query.Statements.filter((statement) => !ignored.has(statement));
  const walk = new ReadWalk();
  if (isNullOrWhitespace(query.Table)) {
    walk.opaque = true;
  } else {
    walk.add(mainRead(query, statements, options));
  }

  walk.statements(statements);
  walk.statements(query.getColumns());
  walk.statements(query.GroupStatements);
  walk.statements(query.JoinStatements);
  walk.relations(query.Relations);
  if (query.CteRecursive !== undefined) {
    walk.opaque = true;
  }

  return walk.result();
}

class ReadWalk {
  public opaque = false;

  private readonly reads = new Map<string, TableRead>();

  public add(read: TableRead): void {
    // Read twice, a table is described only by what both reads allow.
    this.reads.set(read.table, this.reads.has(read.table) ? { table: read.table, kind: 'any' } : read);
  }

  public result(): ReadSet {
    return { tables: [...this.reads.values()], opaque: this.opaque };
  }

  public statements(list: readonly IQueryStatement[]): void {
    for (const statement of list) {
      this.statement(statement);
    }
  }

  public relations(list: readonly IOrmRelation[]): void {
    for (const relation of list) {
      if (relation instanceof BelongsToRelation) {
        this.relations(relation.RelationQuery.Relations);
      } else if (!(relation instanceof OneToManyRelation || relation instanceof ManyToManyRelation || relation instanceof BelongsToRecursiveRelation)) {
        this.opaque = true;
      }
    }
  }

  private statement(statement: IQueryStatement): void {
    if (WhereQueryStatement.isGroup(statement)) {
      this.statements(statement.Builder.Statements);
    } else if (statement instanceof ColumnConditionStatement) {
      this.statements(statement.nested());
    } else if (statement instanceof JoinStatement) {
      this.join(statement);
    } else if (!isTransparent(statement)) {
      this.opaque = true;
    }
  }

  private join(join: JoinStatement): void {
    // A raw join names no table.
    const { table } = join.Joined;
    if (table === undefined || table === '') {
      this.opaque = true;
      return;
    }

    this.add({ table, kind: 'any' });
    this.statements(join.nested());
  }
}

/** Statements that read only columns of the table they belong to; a class this function does not know is not one. */
function isTransparent(statement: IQueryStatement): boolean {
  if (statement instanceof WhereStatement) {
    return !(statement.Value instanceof RawQuery);
  }

  if (statement instanceof RawQueryStatement) {
    return statement.Bindings.length === 0 && CONSTANT_CONDITIONS.includes(statement.Query);
  }

  if (statement instanceof ColumnStatement) {
    return typeof statement.Column === 'string';
  }

  if (statement instanceof GroupByStatement) {
    return typeof statement.Expression === 'string';
  }

  return statement instanceof InStatement || statement instanceof BetweenStatement || statement instanceof InSetStatement || statement instanceof StartsWithStatement || statement instanceof ExactlyStatement || statement instanceof ColumnCompareStatement;
}

function mainRead(query: SelectQueryBuilder, statements: readonly IQueryStatement[], options: ReadSetOptions): TableRead {
  const table = query.Table;
  const terms = conjunctTerms(query, statements);

  const descriptor = extractModelDescriptor(query.Model);
  const keyColumns = descriptor?.TableName === table ? pkColumns(descriptor) : [];
  if (keyColumns.length === 1) {
    const keys = valuesOn(terms, keyColumns[0]);
    if (keys !== undefined) {
      return { table, kind: 'row', keys };
    }
  }

  const allowed = options.partitions?.(table);
  for (const term of terms) {
    const column = termColumn(term);
    const values = column === undefined || (allowed !== undefined && !allowed.includes(column)) ? undefined : termValues(term);
    if (column !== undefined && values !== undefined) {
      return { table, kind: 'part', column, values };
    }
  }

  return { table, kind: 'any' };
}

/**
 * The statements every row of the result satisfies: the `WHERE` statements when no `OR` joins them, a non-negated group
 * of such statements opened up. The statements a populated relation merged in are left out at every depth: they
 * restrict the joined table, and a middleware that groups the caller's conditions may have moved them into its group.
 */
function conjunctTerms(query: SelectQueryBuilder, statements: readonly IQueryStatement[]): IQueryStatement[] {
  // What the where compiler emits: every statement but a HAVING aggregate, a root whereOnJoin() condition included.
  const where = statements.filter((s) => !(s instanceof WhereStatement && s.IsAggregate));
  if (where.slice(1).some((s) => s.Boolean === WhereBoolean.OR)) {
    return [];
  }

  return where
    .filter((s) => !query.isMerged(s))
    .flatMap((s) => (WhereQueryStatement.isGroup(s) && !s.Not ? conjunctTerms(query, s.Builder.Statements) : [s]));
}

function termColumn(statement: IQueryStatement): string | undefined {
  if (statement instanceof WhereStatement) {
    return typeof statement.Column === 'string' && statement.Operator === SqlOperator.EQ ? statement.Column : undefined;
  }

  if (statement instanceof InStatement) {
    return typeof statement.Column === 'string' && !statement.Not ? statement.Column : undefined;
  }

  return undefined;
}

function termValues(statement: IQueryStatement, text: (value: unknown) => string | undefined = tagValue): string[] | undefined {
  const raw: readonly unknown[] = statement instanceof WhereStatement ? [statement.Value] : statement instanceof InStatement ? statement.Values : [];
  const values = raw.map((value) => text(value));
  return values.length > 0 && values.every(isDefined) ? unique(values) : undefined;
}

/** What the terms restrict `column` to, from the first term on it whose values all have a text. */
export function valuesOn(terms: readonly IQueryStatement[], column: string, text?: (value: unknown) => string | undefined): string[] | undefined {
  for (const term of terms) {
    const values = termColumn(term) === column ? termValues(term, text) : undefined;
    if (values !== undefined) {
      return values;
    }
  }

  return undefined;
}
