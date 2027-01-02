import { deserialize, serialize } from 'node:v8';
import { getTypeName } from '@spinajs/di';
import { errorMessage } from '@spinajs/exceptions';
import { CacheValueNotSerializable } from './errors.js';

// Prototypes whose instances node:v8 gives back as they were; any other object comes back as a plain object without its methods.
const EXACT = new Set<unknown>([Object.prototype, null, Array.prototype, Date.prototype, RegExp.prototype, Map.prototype, Set.prototype, ArrayBuffer.prototype]);

function refuse(path: string, what: string): never {
  throw new CacheValueNotSerializable(`cache value at ${path} is ${what}, which node:v8 does not give back as it was; store plain data`);
}

function check(value: unknown, path: string, seen: Set<object>): void {
  if (typeof value === 'function' || typeof value === 'symbol') refuse(path, `a ${typeof value}`);
  if (value === null || typeof value !== 'object' || seen.has(value) || ArrayBuffer.isView(value)) return;
  seen.add(value);
  if (!EXACT.has(Object.getPrototypeOf(value))) refuse(path, `an instance of ${getTypeName(value)}`);
  if (value instanceof Map) {
    for (const [key, item] of value) {
      check(key, `${path}<key>`, seen);
      check(item, `${path}<value>`, seen);
    }
    return;
  }
  if (value instanceof Set) {
    for (const item of value) check(item, `${path}<item>`, seen);
    return;
  }
  for (const [key, item] of Object.entries(value)) check(item, `${path}.${key}`, seen);
}

export function encodeValue(value: unknown): Uint8Array {
  check(value, '$', new Set());
  try {
    return serialize(value);
  } catch (error) {
    throw new CacheValueNotSerializable(`cache value cannot be serialized: ${errorMessage(error)}`, error);
  }
}

/** Throws on bytes that are not a serialized value; a caller reads that as a miss. */
export function decodeValue<T>(bytes: Uint8Array): T {
  // The type is the contract of the key, as with any generic cache: the bytes cannot prove it.
  // Copied, because a Buffer or typed array comes back as a view of the bytes it was read from.
  return deserialize(new Uint8Array(bytes)) as T;
}
