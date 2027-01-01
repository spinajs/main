import { InvalidArgument } from '@spinajs/exceptions';
import { JoinStatement, LikeLiteral, NumberWrapper, SqlOperator, Wrapper, extractModelDescriptor } from '@spinajs/orm';
import type { ISelectQueryBuilder, IWhereBuilder, SortOrder, Wrap } from '@spinajs/orm';
import type { CustomFieldsSpec } from './custom-field-models.js';
import type { CustomFieldDefinition } from './models/CustomFieldDefinition.js';
import { FIELD_TYPES, storageKey } from './types.js';
import type { CustomFieldOperator } from './types.js';

interface StoredValueOperator {
  readonly takes: 'one' | 'pair' | 'list' | 'nothing';
  /** Adds the comparison of `column` of the metadata rows; `values` has one value unless the operator takes more. */
  compare(rows: IWhereBuilder<unknown>, column: string | Wrap, values: unknown[]): void;
}

const one = (operator: SqlOperator): StoredValueOperator => ({ takes: 'one', compare: (rows, column, [value]) => rows.where(column, operator, value) });
const pair = (operator: SqlOperator): StoredValueOperator => ({ takes: 'pair', compare: (rows, column, values) => rows.where(column, operator, values) });
const text = (literal: (value: string) => LikeLiteral): StoredValueOperator => ({ takes: 'one', compare: (rows, column, [value]) => rows.where(column, SqlOperator.LIKE, literal(String(value))) });
const list = (compare: StoredValueOperator['compare']): StoredValueOperator => ({ takes: 'list', compare });

const nothing: StoredValueOperator = { takes: 'nothing', compare: () => undefined };
const contains = text((value) => LikeLiteral.contains(value));

export const OPERATORS: Readonly<Record<CustomFieldOperator, StoredValueOperator>> = {
  eq: one(SqlOperator.EQ),
  neq: one(SqlOperator.NOT),
  gt: one(SqlOperator.GT),
  gte: one(SqlOperator.GTE),
  lt: one(SqlOperator.LT),
  lte: one(SqlOperator.LTE),
  between: pair(SqlOperator.BETWEEN),
  notbetween: pair(SqlOperator.NOT_BETWEEN),
  in: list((rows, column, values) => rows.whereIn(column, values)),
  nin: list((rows, column, values) => rows.whereNotIn(column, values)),
  like: contains,
  // As in @spinajs/orm-http: `b-like` has the wildcard at the beginning, `e-like` at the end.
  'b-like': text((value) => LikeLiteral.endsWith(value)),
  'e-like': text((value) => LikeLiteral.startsWith(value)),
  nlike: {
    takes: 'one',
    compare: (rows, column, values) =>
      rows.whereNot(function () {
        contains.compare(this, column, values);
      }),
  },
  'in-set': list((rows, _column, values) => rows.whereInSet('Value', values)),
  'nin-set': list((rows, _column, values) => rows.whereNotInSet('Value', values)),
  isnull: nothing,
  notnull: nothing,
};

/** An EXISTS over the metadata row of the field. `values` are in the form `IFieldType.compared()` answers. */
export function filterByStoredValue(query: IWhereBuilder<unknown>, spec: CustomFieldsSpec, field: CustomFieldDefinition, operator: CustomFieldOperator, values: unknown[]): void {
  const column = FIELD_TYPES[field.Type].numeric ? Wrapper.Number('Value') : 'Value';
  const key = storageKey(field.Key);
  const matching = function (this: IWhereBuilder<unknown>): void {
    this.where('Key', key);
    OPERATORS[operator].compare(this, column, values);
  };
  if (operator === 'isnull') query.whereNotExists(spec.relation, matching);
  else query.whereExist(spec.relation, matching);
}

/** Sorts by the field through a LEFT JOIN of its metadata row, so an owner without a value stays in the result. */
export function sortByStoredValue(query: ISelectQueryBuilder, spec: CustomFieldsSpec, field: CustomFieldDefinition, order: SortOrder): void {
  if (!field.Sortable) {
    throw new InvalidArgument(`custom field ${field.Key} of ${field.Entity} is not sortable`, field.Key);
  }
  const alias = `cf_${field.Id}`;
  // As order() drops a column that the query is sorted by already.
  if (query.JoinStatements.some((join) => join instanceof JoinStatement && join.Joined.alias === alias)) return;
  const deletedAt = extractModelDescriptor(spec.metadata)?.SoftDelete?.DeletedAt;
  query.leftJoin({
    joinModel: spec.metadata,
    joinTableAlias: alias,
    joinTableForeignKey: spec.foreignKey,
    sourceTablePrimaryKey: spec.primaryKey,
    callback(this: IWhereBuilder<unknown>) {
      this.where('Key', storageKey(field.Key));
      // A join callback has no scope that hides the deleted rows.
      if (deletedAt) this.whereNull(deletedAt);
    },
    queryCallback(this: ISelectQueryBuilder<unknown>) {
      this.order({ column: 'Value', order, wrapper: FIELD_TYPES[field.Type].numeric ? NumberWrapper : undefined });
    },
  });
}
