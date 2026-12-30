import { deserialize, serialize } from 'node:v8';
import { Singleton } from '@spinajs/di';
import { CacheValueNotSerializable } from './errors.js';

/** Values of a cache to bytes and back. A value that would not come back as it was is refused. */
@Singleton()
export class CacheCodec {
  // Prototypes whose instances node:v8 gives back as they were; any other object comes back as a plain object without its methods.
  private static readonly EXACT = new Set<unknown>([Object.prototype, null, Array.prototype, Date.prototype, RegExp.prototype, Map.prototype, Set.prototype, ArrayBuffer.prototype]);

  /** Throws CacheValueNotSerializable, with the path of the part it refuses. */
  public encode(value: unknown): Uint8Array {
    this.check(value, '$', new Set());
    try {
      return serialize(value);
    } catch (error) {
      throw new CacheValueNotSerializable(`cache value cannot be serialized: ${error instanceof Error ? error.message : String(error)}`, error);
    }
  }

  /** Throws on bytes that are not a serialized value; a caller reads that as a miss. */
  public decode<T>(bytes: Uint8Array): T {
    // The type is the contract of the key, as with any generic cache: the bytes cannot prove it.
    // Copied, because a Buffer or typed array comes back as a view of the bytes it was read from.
    return deserialize(new Uint8Array(bytes)) as T;
  }

  private check(value: unknown, path: string, seen: Set<object>): void {
    if (typeof value === 'function' || typeof value === 'symbol') this.refuse(path, `a ${typeof value}`);
    if (value === null || typeof value !== 'object' || seen.has(value) || ArrayBuffer.isView(value)) return;
    seen.add(value);
    const proto: unknown = Object.getPrototypeOf(value);
    if (!CacheCodec.EXACT.has(proto)) this.refuse(path, `an instance of ${this.className(proto)}`);
    if (value instanceof Map) {
      for (const [key, item] of value) {
        this.check(key, `${path}<key>`, seen);
        this.check(item, `${path}<value>`, seen);
      }
      return;
    }
    if (value instanceof Set) {
      for (const item of value) this.check(item, `${path}<item>`, seen);
      return;
    }
    for (const [key, item] of Object.entries(value)) this.check(item, `${path}.${key}`, seen);
  }

  private refuse(path: string, what: string): never {
    throw new CacheValueNotSerializable(`cache value at ${path} is ${what}, which node:v8 does not give back as it was; store plain data`);
  }

  private className(proto: unknown): string {
    if (typeof proto === 'object' && proto !== null && 'constructor' in proto && typeof proto.constructor === 'function') return proto.constructor.name;
    return 'an unknown class';
  }
}
