import { NewInstance } from '@spinajs/di';

/**
 * Quotes identifiers — table, column and alias names — the way one dialect spells them.
 *
 * Resolved from the driver's container like every other compiler and statement, so each connection quotes in its own
 * dialect. A driver must register its own: backticks are MySQL and SQLite, brackets are MSSQL, and MySQL rejects the
 * ANSI double quote unless `ANSI_QUOTES` is on, so nothing is portable enough for a default registration. Without
 * one, the statements and compilers of `@spinajs/orm-sql` fail when the first query compiles; only the text
 * {@link quoterOf} covers still gets backticks.
 */
@NewInstance()
export abstract class IdentifierQuoter {
  /**
   * Quotes one identifier, escaping the quote character if the name contains it.
   */
  public abstract quote(name: string): string;

  /**
   * Quotes a possibly schema-qualified name, quoting each dot-separated part on its own:
   * `schema.table` becomes `` `schema`.`table` ``, never `` `schema.table` `` — the latter
   * is a single identifier and every one of these databases rejects it as a table
   * reference.
   *
   * A table whose name genuinely contains a dot cannot be expressed through the APIs that
   * take a qualified name as one string; it never could.
   */
  public quoteQualified(name: string): string {
    return String(name)
      .split('.')
      .map((part) => this.quote(part))
      .join('.');
  }
}

const LEGACY_BACKTICK_QUOTER = { quote: (name: string) => `\`${name}\``, quoteQualified: (name: string) => `\`${name}\`` };

/**
 * The quoter of a builder's driver, for the SQL the orm core writes itself as RawQuery text, such as relation
 * conditions. The backticks without a registered quoter are for the core's own fake drivers, not a default a real
 * driver can rely on.
 */
export function quoterOf(builder: unknown): IdentifierQuoter {
  const container = (builder as { Driver?: { Container?: { hasRegistered(s: unknown): boolean; resolve<T>(s: unknown): T } } } | undefined)?.Driver?.Container;
  return container?.hasRegistered(IdentifierQuoter) ? container.resolve<IdentifierQuoter>(IdentifierQuoter) : LEGACY_BACKTICK_QUOTER;
}

/**
 * Writes a VALUE into SQL text the way one dialect spells literals.
 *
 * Only for statements the engine stores as text and therefore cannot bind into -
 * CREATE VIEW and CREATE EVENT. Every other statement keeps binding its values.
 * No default registration, for the same reason {@link IdentifierQuoter} has none.
 */
@NewInstance()
export abstract class LiteralQuoter {
  public abstract quote(value: unknown): string;
}
