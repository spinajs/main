import { LazyQueryStatement, SqlOperator, WhereBoolean, WhereBuilder, WhereQueryStatement, WhereStatement, extractModelDescriptor } from '@spinajs/orm';
import type { IQueryStatement, IWhereBuilder, QueryBuilder } from '@spinajs/orm';

type Where = IWhereBuilder<unknown>;
type Model = QueryBuilder['Model'];

const isHaving = (statement: IQueryStatement): boolean => statement instanceof WhereStatement && statement.IsAggregate;

/**
 * The recursive member of a CTE keeps these only at the top level (orm-sql's rule for a recursive query): in the
 * group they would confine its anchor alone. The compiler ANDs a `Scope` statement with the whole where, and a row
 * filter left beside the group is one joined by AND.
 */
function staysBeside(statement: IQueryStatement, model: Model): boolean {
  if (statement.RowFilter === true) return statement.Boolean === WhereBoolean.AND;
  if (statement.Scope !== true || !(statement instanceof WhereStatement) || statement.IsAggregate || model === undefined) return false;
  const descriptor = extractModelDescriptor(model);
  return [descriptor?.SoftDelete?.DeletedAt, descriptor?.Archived?.ArchivedAt].some((column) => column !== undefined && statement.Column === column);
}

/**
 * The shape confine() leaves, read from the statements themselves: one builder can be confined twice, as a sub-query
 * that also runs on its own, one used twice in a statement, or a clone of a confined one. A caller's own
 * `where(column, tenant)` is not the tenant condition: it carries no row filter mark, which the recursive member reads.
 */
function isConfined(query: Where, column: string, tenant: string, model: Model): boolean {
  const conditions = query.Statements.filter((statement) => !isHaving(statement));
  const last = conditions.at(-1);
  const callers = conditions.slice(0, -1).filter((statement) => !staysBeside(statement, model));
  const byTenant = last instanceof WhereStatement && last.RowFilter === true && last.Column === column && last.Operator === SqlOperator.EQ && last.Value === tenant && last.Boolean === WhereBoolean.AND && last.OnJoin !== true;
  return byTenant && callers.length <= 1 && callers.every((statement) => WhereQueryStatement.isGroup(statement));
}

/**
 * `(what the caller wrote) AND column = tenant`. The ORM joins where statements without grouping them, so the
 * caller's statements move into one group first and an orWhere cannot leave it; HAVING statements, the soft-delete
 * and archive filters and the row filters stay where they are.
 */
export function confine(query: Where, column: string, tenant: string, model?: Model): void {
  if (isConfined(query, column, tenant, model)) return;
  const statements = query.Statements;
  const callers = statements.filter((statement) => !isHaving(statement) && !staysBeside(statement, model));
  const beside = statements.filter((statement) => !isHaving(statement) && staysBeside(statement, model));
  const having = statements.filter(isHaving);
  statements.length = 0;
  if (callers.length > 0) {
    query.where(function () {
      for (const statement of callers) {
        // Adopted, not rebound: a clone of the group would bind a Lazy to the group's builder, which it cannot
        // compile against. Every relation sub-query correlates through one.
        if (statement instanceof LazyQueryStatement && this instanceof WhereBuilder) this.adopt([statement]);
        else this.Statements.push(statement);
      }
    });
  }
  statements.push(...beside);
  query.where(column, tenant);
  const condition = statements.at(-1);
  if (condition !== undefined) condition.RowFilter = true;
  statements.push(...having);
}
