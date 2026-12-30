import { InvalidArgument } from '@spinajs/exceptions';
import { isNonEmptyString, isPlainObject, isStringArray, parseDuration, unique } from '@spinajs/util';

/** The options as given; refuses another shape and any name outside `names`. `where` starts every message. */
export function checkedOptions(where: string, options: unknown, names: readonly string[]): Record<string, unknown> {
  if (!isPlainObject(options)) throw new InvalidArgument(`${where}: options must be an object`);
  const unknown = Object.keys(options).find((name) => !names.includes(name));
  if (unknown !== undefined) throw new InvalidArgument(`${where}: unknown option '${unknown}'`);
  return options;
}

export function durationOption(where: string, field: string, value: unknown, minimum: 'above 0' | 'at least 0'): number | string {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new InvalidArgument(`${where}: ${field} must be milliseconds or a duration such as '5m', got ${JSON.stringify(value)}`, field);
  }
  const ms = parseDuration(value, `${where}: ${field}`);
  if (minimum === 'above 0' && ms === 0) throw new InvalidArgument(`${where}: ${field} must be above 0, got ${JSON.stringify(value)}`, field);
  return value;
}

/** The distinct strings of the list; `what` names its members in the message. */
export function listOption(where: string, field: string, what: string, value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!isStringArray(value, { nonEmpty: true })) throw new InvalidArgument(`${where}: ${field} must be a list of ${what}, got ${JSON.stringify(value)}`, field);
  return unique(value);
}

export function cacheOption(where: string, value: unknown): string | undefined {
  if (value === undefined || isNonEmptyString(value)) return value;
  throw new InvalidArgument(`${where}: cache must be a cache name, got ${JSON.stringify(value)}`, 'cache');
}
