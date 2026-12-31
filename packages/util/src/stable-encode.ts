import { InvalidArgument } from '@spinajs/exceptions';

/**
 * A text for `value` that keeps types apart, for a key or a hash: two values give the same text only when they are
 * equal, so `1`, `1n`, `'1'` and `new Date(1)` give four. The order of object keys, map entries and set items does not
 * count, an `undefined` property is the same as a missing one, and `-0` is `0`. The text is not JSON and is not meant
 * to be parsed; for a JSON text use {@link stableStringify}.
 *
 * Symbol keys, non-enumerable properties and extra properties of an array are not read, and an instance of a subclass
 * of Array, Map, Set or Date counts as its base class.
 *
 * @param value - a string, number, bigint, boolean, null, undefined, plain object, array, Date, Map, Set or bytes
 *   ( Buffer, typed array, DataView ), nested in any way
 * @throws InvalidArgument naming the path: a function, a symbol, a class instance or a cycle
 * @example
 * stableEncode(['users', { b: 1n, a: new Date(0) }]); // '["users",{"a":D0,"b":i1}]'
 */
export function stableEncode(value: unknown): string {
  return encode(value, '$', []);
}

/** Type-tagged and prefix-free. The output may be stored or hashed by callers: a change of it is a breaking change. */
function encode(value: unknown, path: string, holders: object[]): string {
  switch (typeof value) {
    // JSON quoting keeps a string from reading as structure and escapes lone surrogates, which UTF-8 would turn into U+FFFD.
    case 'string':
      return JSON.stringify(value);
    case 'number':
      return `n${value}`;
    case 'bigint':
      return `i${String(value)}`;
    case 'boolean':
      return value ? 't' : 'f';
    case 'undefined':
      return 'u';
    case 'object': {
      if (value === null) return 'l';
      if (holders.includes(value)) refuse(path, 'a cycle');
      holders.push(value);
      const encoded = encodeObject(value, path, holders);
      holders.pop();
      return encoded;
    }
    default:
      return refuse(path, `a ${typeof value}`);
  }
}

function encodeObject(value: object, path: string, holders: object[]): string {
  if (Array.isArray(value)) {
    // Not map(): it skips the holes of a sparse array.
    return listOf(Array.from(value, (item: unknown, i) => encode(item, `${path}[${i}]`, holders)));
  }
  if (value instanceof Date) return `D${value.getTime()}`;
  if (ArrayBuffer.isView(value)) {
    return `x${Object.prototype.toString.call(value).slice(8, -1)}(${Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex')})`;
  }
  if (value instanceof Map) {
    return `M${listOf([...value].map(([key, item]) => `${encode(key, `${path}<key>`, holders)}:${encode(item, `${path}<value>`, holders)}`).sort())}`;
  }
  if (value instanceof Set) return `S${listOf([...value].map((item) => encode(item, `${path}<item>`, holders)).sort())}`;

  const proto: unknown = Object.getPrototypeOf(value);
  // Not encoded by its fields: two classes with equal fields would give one text, and lazy state inside an instance changes them.
  if (proto !== Object.prototype && proto !== null) refuse(path, describeInstance(proto));
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${encode(item, `${path}.${key}`, holders)}`).sort().join(',')}}`;
}

const listOf = (items: string[]): string => `[${items.join(',')}]`;

// A class prototype owns its constructor; an Object.create prototype does not, and another realm's fails instanceof Object.
function describeInstance(proto: unknown): string {
  if (proto instanceof Object) {
    const ctor: unknown = Object.getOwnPropertyDescriptor(proto, 'constructor')?.value;
    if (typeof ctor === 'function' && ctor.prototype === proto) return `an instance of ${ctor.name}`;
  }
  return 'an object whose prototype is not Object.prototype (made in another realm or by Object.create)';
}

function refuse(path: string, what: string): never {
  throw new InvalidArgument(
    `stableEncode: the value at ${path} is ${what}, which has no key encoding; pass a plain value instead (a string, number, bigint, boolean, null, ` +
      `plain object, array, Date, Map, Set or bytes), such as a luxon DateTime's toISO() or toMillis(), or a model's primary key`,
    'value',
  );
}
