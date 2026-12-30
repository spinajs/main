import { DateTime } from 'luxon';
import { InvalidArgument } from '@spinajs/exceptions';
import { replacer as baseReplacer, reviver as baseReviver, ICustomDataType } from '@spinajs/util';

/**
 * Shared session-data serialization codec (fixes B5 — symmetric write/read).
 *
 * Persistent session stores (db / dynamodb / redis) use this pair so the
 * `replacer` used on write and the `reviver` used on read are symmetric and
 * structural types survive the round-trip:
 *  - `Map` / `Set` / `Date` via the shared @spinajs/util replacer/reviver,
 *  - luxon `DateTime` via a tagged wrapper.
 *
 * The in-memory store keeps live objects and does not use this codec.
 */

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
function sessionReviver(key: string, value: ICustomDataType | unknown): unknown {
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
 * is a store defect and throws: an empty map has no facts, so the issuer would sign the user out and nothing would say why.
 *
 * @throws `InvalidArgument` for anything that is not stored session data; the message never quotes it
 */
export function decodeSessionData(data: string | unknown): Map<string, unknown> {
  if (typeof data !== 'string' && (data === null || typeof data !== 'object')) {
    throw new InvalidArgument(`Cannot decode session data: expected a JSON string or an already-parsed object, got ${data === null ? 'null' : typeof data}`, 'data');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof data === 'string' ? data : JSON.stringify(data), sessionReviver);
  } catch {
    // Refused below, without the original error: its message quotes the stored content.
  }
  if (!(parsed instanceof Map)) {
    throw new InvalidArgument('Cannot decode session data: it is not a stored session', 'data');
  }
  return parsed as Map<string, unknown>;
}
