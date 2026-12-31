import { Container, IContainer, Inject, NewInstance } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { DatetimeValueConverter, LiteralQuoter } from '@spinajs/orm';
import { DateTime } from 'luxon';

/**
 * Escapes a DDL string *literal* (SET/ENUM member, COMMENT, CHARACTER SET,
 * COLLATE, string DEFAULT). These are single-quoted string literals, NOT
 * identifiers, so the correct escaping is doubling embedded single quotes.
 * Returns the value WITHOUT the surrounding quotes so callers keep their exact
 * quoting; for a value with no quote the output is byte-identical.
 */
export function escapeStringLiteral(value: string): string {
  return String(value).replace(/'/g, "''");
}

/**
 * The plain ANSI spelling: single quotes with embedded quotes doubled, 1 / 0 for booleans.
 * Valid sqlite as it is; the other drivers override `quoteString` / `quoteBoolean`.
 */
@NewInstance()
@Inject(Container)
export class SqlLiteralQuoter extends LiteralQuoter {
  constructor(protected container: IContainer) {
    super();
  }

  public quote(value: unknown): string {
    if (value === null || value === undefined) {
      return 'NULL';
    }

    switch (typeof value) {
      case 'number':
        if (!Number.isFinite(value)) {
          throw new InvalidArgument(`cannot write ${value} as an SQL literal`);
        }
        return String(value);
      case 'bigint':
        return value.toString();
      case 'boolean':
        return this.quoteBoolean(value);
      case 'string':
        return this.quoteString(value);
    }

    if (value instanceof Date || DateTime.isDateTime(value)) {
      return this.quoteDate(value);
    }

    throw new InvalidArgument(`cannot write a value of type ${(value as object).constructor?.name ?? typeof value} as an SQL literal`);
  }

  protected quoteString(value: string): string {
    return `'${escapeStringLiteral(value)}'`;
  }

  protected quoteBoolean(value: boolean): string {
    return value ? '1' : '0';
  }

  protected quoteDate(value: Date | DateTime): string {
    return this.quoteString(this.dateText(value));
  }

  protected dateText(value: Date | DateTime): string {
    const converter = this.container.resolve<DatetimeValueConverter>(DatetimeValueConverter);
    const converted = converter.toDB(value, null as any, null as any);

    // The shipped converters throw for an invalid date; one registered by an application may
    // answer `null`, which would otherwise become the literal string 'null'.
    if (converted === null || converted === undefined) {
      throw new InvalidArgument('cannot write an invalid date as an SQL literal');
    }

    return String(converted);
  }
}

const QUOTES = ["'", '"', '`'];

/**
 * Writes `bindings` into the `?` placeholders of `expression`.
 *
 * Placeholders inside quoted regions and comments are left alone. A backslash is NOT an
 * escape here and `[...]` is not quoting ( it is array syntax in postgres ).
 */
export function inlineBindings(expression: string, bindings: unknown[], quoter: LiteralQuoter): string {
  if (!bindings || bindings.length === 0) {
    return expression;
  }

  let out = '';
  let used = 0;
  let i = 0;

  while (i < expression.length) {
    const ch = expression[i];

    if (QUOTES.includes(ch)) {
      let end = i + 1;
      while (end < expression.length) {
        if (expression[end] === ch) {
          if (expression[end + 1] !== ch) {
            break;
          }
          end++;
        }
        end++;
      }
      out += expression.substring(i, end + 1);
      i = end + 1;
      continue;
    }

    if (ch === '-' && expression[i + 1] === '-') {
      const eol = expression.indexOf('\n', i);
      const end = eol === -1 ? expression.length : eol;
      out += expression.substring(i, end);
      i = end;
      continue;
    }

    if (ch === '/' && expression[i + 1] === '*') {
      const close = expression.indexOf('*/', i + 2);
      const end = close === -1 ? expression.length : close + 2;
      out += expression.substring(i, end);
      i = end;
      continue;
    }

    if (ch === '?') {
      if (used >= bindings.length) {
        throw new InvalidOperation(`expression has more placeholders than its ${bindings.length} bindings`);
      }
      out += quoter.quote(bindings[used++]);
      i++;
      continue;
    }

    out += ch;
    i++;
  }

  if (used !== bindings.length) {
    throw new InvalidOperation(`expression has ${used} placeholders but ${bindings.length} bindings`);
  }

  return out;
}
