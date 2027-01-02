import { DateTime } from 'luxon';
import { InvalidArgument } from '@spinajs/exceptions';
import { replacer as baseReplacer, reviver as baseReviver, ICustomDataType } from '@spinajs/util';

// The codec of the persistent stores: @spinajs/util's replacer and reviver for Map, Set and Date, and a tag for DateTime.

const DATETIME_TAG = 'DateTime';

/**
 * `JSON.stringify` replacer. Must read the RAW value from the holder (`this`)
 * because luxon's `DateTime.prototype.toJSON` would otherwise stringify the
 * DateTime to an ISO string before we can tag it.
 */
function sessionReplacer(this: Record<string, unknown>, key: string, value: unknown): unknown {
  const raw = this[key];
  if (raw instanceof DateTime) {
    return { dataType: DATETIME_TAG, value: raw.toISO() };
  }
  // Needs the holder as well: the Date arrives here already turned into a string by its toJSON.
  return baseReplacer.call(this, key, value);
}

/**
 * `JSON.parse` reviver paired with {@link sessionReplacer}.
 */
function sessionReviver(key: string, value: unknown): unknown {
  if (value && typeof value === 'object' && (value as ICustomDataType).dataType === DATETIME_TAG) {
    return DateTime.fromISO((value as ICustomDataType).value as string);
  }
  return baseReviver(key, value as ICustomDataType);
}

/**
 * Serializes a session `Data` map to a JSON string, preserving `Map` / `Set` /
 * `Date` / `DateTime` values.
 *
 * @param data - the session data map
 */
export function encodeSessionData(data: Map<string, unknown>): string {
  return JSON.stringify({ dataType: 'Map', value: Array.from(data.entries()) }, sessionReplacer);
}

/**
 * Restores a session `Data` map from a JSON string or an already-parsed object (a MySQL `json` column). Anything else
 * is a store defect and throws, rather than decoding as an empty, anonymous session.
 *
 * @throws `InvalidArgument` when `data` is neither a string nor a non-null object
 */
export function decodeSessionData(data: unknown): Map<string, unknown> {
  if (typeof data !== 'string' && (data === null || typeof data !== 'object')) {
    throw new InvalidArgument(`Cannot decode session data: expected a JSON string or an already-parsed object, got ${data === null ? 'null' : typeof data}`, 'data');
  }

  const parsed: unknown = JSON.parse(typeof data === 'string' ? data : JSON.stringify(data), sessionReviver);
  return parsed instanceof Map ? (parsed as Map<string, unknown>) : new Map<string, unknown>();
}
