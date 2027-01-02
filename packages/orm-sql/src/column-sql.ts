import type { IContainer } from '@spinajs/di';
import { IdentifierQuoter, Wrap, WrapStatement } from '@spinajs/orm';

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

/** As {@link _columnWrap}, for a column that may be wrapped, e.g. in `DATE(...)`: the engine's wrap statement then writes it. */
export function columnOrWrapSql(container: IContainer, quoter: IdentifierQuoter, column: string | Wrap, tableAlias: string | undefined, isAggregate?: boolean): string {
  return column instanceof Wrap ? container.resolve<WrapStatement>(column.Wrapper, [column.Column, tableAlias]).wrap() : _columnWrap(quoter, column, tableAlias, isAggregate);
}
