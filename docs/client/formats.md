# Server checks in the browser

`@spinajs/client/formats` holds the checks the server's validation applies to strings, numbers and arrays, as plain functions without dependencies. The generated `client.zod.ts` is built from them. Import them when a form or a script has to say "the server will accept this" without zod: other libraries read the same names (`email`, `date-time`, `url`) differently.

```ts sample
import { formatPredicate, isDecimal, isEmail, maxCodePoints } from '@spinajs/client/formats';

const fitsColumn = maxCodePoints(64);

export function problems(input: { email: string; price: string; name: string }): string[] {
  return [...(isEmail(input.email) ? [] : ['email']), ...(isDecimal(input.price) ? [] : ['price']), ...(fitsColumn(input.name) ? [] : ['name'])];
}

/** `format` comes from a JSON Schema; a format the server does not know is not checked. */
export const matches = (format: string, value: string): boolean => formatPredicate(format)?.(value) ?? true;
```

## Formats

| Function | `format` | Note |
| --- | --- | --- |
| `isDate`, `isTime`, `isDateTime` | `date`, `time`, `date-time` | `isTime` and `isDateTime` accept text without a time zone |
| `isDuration` | `duration` | ISO 8601, `P3DT4H` |
| `isUri`, `isUriReference`, `isUriTemplate`, `isUrl` | `uri`, `uri-reference`, `uri-template`, `url` | |
| `isEmail`, `isHostname`, `isIpv4`, `isIpv6` | `email`, `hostname`, `ipv4`, `ipv6` | |
| `isUuid`, `isRegex`, `isByte` | `uuid`, `regex`, `byte` | `byte` is base64 |
| `isJsonPointer`, `isJsonPointerUriFragment`, `isRelativeJsonPointer` | `json-pointer`, `json-pointer-uri-fragment`, `relative-json-pointer` | |
| `isDecimal` | `decimal` | `12.50`, `-0.5`; no exponent, no `+`, no leading zeros |
| `isPassword`, `isBinary` | `password`, `binary` | always `true`: the server does not check them |
| `isInt32`, `isInt64`, `isFloat`, `isDouble` | `int32`, `int64`, `float`, `double` | take a number. `isInt64` checks only that it is an integer; `isFloat` and `isDouble` are always `true` |

`formatPredicate(name)` returns the function of a string format and `numberFormatPredicate(name)` that of a number format, both `undefined` for a name the server does not know. The server then accepts every value.

## Lengths, numbers and equality

| Function | Checks |
| --- | --- |
| `minCodePoints(n)`, `maxCodePoints(n)` | `minLength` and `maxLength`. They count code points, so an emoji is 1, where `string.length` says 2 |
| `ajvMultipleOf(n)` | `multipleOf`, with the server's rounding: `ajvMultipleOf(0.1)(0.3)` is `false` |
| `jsonEqual(a, b)`, also exported as `ajvEqual` | deep equality as `const` and `enum` use it; the order of keys does not matter |
| `ajvUniqueItems(items)` | `uniqueItems: true` |
| `uniqueItemProperties(keys, scalar)` | the `uniqueItemProperties` keyword; `scalar[i]` says whether `keys[i]` holds a scalar |

## Coercion

The server converts query, path, header and cookie values to the type of the schema before it checks them. A JSON body is never converted. These functions do the same conversion, and return a value they cannot convert unchanged:

| Function | Conversion |
| --- | --- |
| `coerceNumber`, `coerceInteger`, `coerceString`, `coerceBoolean`, `coerceNull`, `coerceArray` | to one type: `coerceNumber('2')` is `2`, `coerceBoolean('true')` is `true`, `coerceArray('a')` is `['a']` |
| `ajvCoerce(value, types)` | to the first of `types` that fits, in the order given |
| `numberArgument`, `booleanArgument` | a whole route argument typed `number` or `boolean`. `''` and `null` are an absent number and a `false` boolean. For a boolean, `1` and `0` count as `true` and `false`, also as text; the server refuses any other value, so it is returned unchanged |

The rest of the entry point (`replayLocal`, `finiteReplay`, `coerceIn`, `dataRef` and others) serves the generated schemas and has no use outside them.

## Related

- [zod schemas](zod.md): the same checks as complete schemas of your DTOs.
- [Validation on the server](../validation/README.md)
