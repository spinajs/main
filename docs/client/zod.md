# zod schemas

`generateClientFiles({ manifest, zod: true })`, or `spinajs generate:client --zod`, writes `client.zod.ts` next to `client.ts`: a zod schema for every named DTO the client uses, as strict as the server's validation of that DTO, plus per-route argument schemas for forms. zod is an optional peer dependency (`zod@^4.1.0`). With `--zod-mini` (`zod: { mini: true }`) the file uses `zod/mini`.

```ts sample
import { generateClientFiles } from '@spinajs/client';
import { readManifest } from '@spinajs/manifest';

export async function writeZod(): Promise<string> {
  const files = await generateClientFiles({ manifest: await readManifest('app.manifest.json'), zod: { unsupported: 'warn' } });
  for (const file of files) {
    for (const d of file.diagnostics ?? []) console.warn(`${file.path}: ${d.code} ${d.schema}#${d.pointer}: ${d.message}`);
  }
  return files.find((f) => f.path === 'client.zod.ts')?.contents ?? '';
}
```

## What the file holds

| Export | What it is |
| --- | --- |
| `<Name>Schema` | the DTO as the server validates it in a JSON body: never coerced, `satisfies z.ZodType<Name>` |
| `<Name>Coerced` | for a DTO reached from a query, path, header or cookie argument: the same checks after Ajv's coercion of strings (`'2'` becomes `2`) |
| `<Name>Defaults` | the `default` values of the schema, for a form's initial values; never applied by the schemas |
| `routeSchemas.<controller>.<handler>.<argument>` | what the server checks for each argument of each route (below) |
| `replySchemas`, `zodReplies()` | with `--zod-replies`: lenient reply schemas, see [Reply parsing and form errors](reply-parsing-and-forms.md) |

Form fields, files and raw or XML bodies have no entry in `routeSchemas`. For the rest it follows how the server checks each argument: a whole-body root accepts undeclared keys and drops them (`z.object(X.shape)`), a whole query, path, header or cookie root is closed and coerced (`<Name>Coerced`), a single number or boolean argument is converted first (`z.preprocess(numberArgument, ...)`). A JSON query argument (`?query=<json>`) is parsed, then coerced like any other query value. An absent (`undefined`, `null` or `''`) number, string or bigint argument passes, as the server accepts it, and an absent boolean argument reads as `false`. A scalar argument whose decorator declares `{ required: true }` (`@Query(undefined, { required: true })`) refuses an absent value, as the server answers 400. A TypeScript parameter that is not optional is not required: the server only checks the decorator option.

## Mapping

| JSON Schema | zod | Why |
| --- | --- | --- |
| `{}` nested / at a root, `false` | `z.unknown()` / `z.custom<Name>()`, `z.never()` | a root keeps the open interface `client.ts` declares |
| `type: 'number'` | `z.number()` | zod refuses `NaN` and infinities, and so does the server |
| `type: 'integer'` | `z.number().refine(Number.isInteger)` | `z.int()` stops at safe integers, Ajv does not |
| `type: [A, 'null']`, `anyOf: [X, { type: 'null' }]` | `X.nullable()` | |
| `type: [A, B]` | `z.union([...])`, each keyword on its own type | |
| `const`, `enum` | `z.literal(...)`, `z.enum([...])`; objects and arrays through `jsonEqual` | Ajv's deep equality |
| `minLength` / `maxLength` | code-point refines | Ajv counts code points; zod's `.min()` counts UTF-16 units, so an emoji would count twice |
| `pattern` | `.regex(new RegExp(p, 'u'))` | Ajv compiles with the `u` flag |
| `format` | the predicate `ajv-formats` uses, from `@spinajs/client/formats` | zod's own `email`, `datetime` and `url` differ from Ajv's |
| `format: 'password'`, `'binary'` | no check | the server checks neither |
| `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum` | `.gte`, `.lte`, `.gt`, `.lt` | |
| `multipleOf` | `ajvMultipleOf` | Ajv's float rule, not zod's |
| `items`, tuples, `additionalItems` | `z.array`, `z.tuple([...], rest)` | |
| `minItems` / `maxItems` | a union of tuples up to 20 items, a tuple with a rest element for `minItems` alone, `.max()` above 20 | the tuples match how `client.ts` types the array |
| `uniqueItems`, `contains` | `ajvUniqueItems`, a refine | |
| object with `additionalProperties: false` | `z.strictObject` | a nested object refuses undeclared keys on the server too |
| object with `additionalProperties` absent or `true` | `z.looseObject` | |
| `additionalProperties: X` | `.catchall(X)` | |
| `patternProperties`, `propertyNames`, `minProperties`, `maxProperties`, `dependencies` | refines over the object | no zod keyword |
| `$ref` to a manifest schema | the named schema; recursion through getters or `z.lazy` | |
| `anyOf` / `oneOf` | `z.union`; `oneOf` with `x-discriminator`: `z.discriminatedUnion`; without: exactly one member must pass | |
| `allOf` of closed objects | one strict object over all their properties | the server merges them the same way |
| `allOf` with an open member | `z.intersection`; in a `<Name>Coerced` schema the members in turn | Ajv converts the value in place, so a member reads what the one before it left |
| `not`, `if` / `then` / `else` | refines | |
| `$data`, `$merge`, `$patch`, `range`, `exclusiveRange`, `transform`, `uniqueItemProperties` | mapped as Ajv reads them (see the next table for the rest of `ajv-keywords`) | |
| `x-explicit: 'partial'` | `z.custom<Name>()` | the server does not check it either |
| `default` | collected into `<Name>Defaults` | |

## What cannot be mapped

Each fallback accepts more than the server, never less, and is reported as a diagnostic: `{ code, severity, schema, pointer, message }` on the file (`generateClientFiles`) and on stderr (`spinajs generate:client`, see the [CLI reference](../cli/08-command-reference.md#generateclient)). `--zod-unsupported error` makes them errors.

| Code | When | The schema at that node |
| --- | --- | --- |
| `ZOD001` | a `$ref` the manifest does not hold (a `@Schema` file in `system.dirs.schemas`), a schema Ajv refuses, or a `propertyNames` that coerces its key | accepts anything |
| `ZOD002` | a format the server's Ajv does not know | no format check; the server does none either |
| `ZOD003` | a keyword not mapped: `$async`, `instanceof`, `dynamicDefaults`, `select`, `regexp` with flags, a `$merge` it cannot resolve, a keyword an app adds | the keyword is dropped |
| `ZOD003` | a `contains` in the schema of `items`, `additionalItems`, `additionalProperties` or `patternProperties`: the server answers an empty array there as it answered the item before | the item or property value accepts anything, and a `not`, `if`, `oneOf` or `contains` around it is not checked |
| `ZOD004` | in a `<Name>Coerced` schema, a keyword that may read a value another schema converted: a `not` or `if` that holds a `type`, a `contains`, `dependencies` or `patternProperties` when it or a keyword next to it converts, or a converted union that holds two objects, a list of objects or of mixed scalars, an intersection of scalars, a nested named union, or a schema without a `type` | the node that holds the keyword accepts anything and is not converted: `'5'` stays text although its type says number; a `$data` keyword is dropped |
| `ZOD004` | at the root of a `<Name>Coerced` schema, a `oneOf` with a number, or an `anyOf` with a list of numbers | accepts `'1e400'`, which the server refuses where the schema is a property |

An explicit `@Schema` the server validates with `DataValidator` and the app's `validation` options (`coerceTypes: true`, `useDefaults: true` by default) is not mirrored: the generated schema follows the manifest's derived validation. A Standard Schema `@Schema` (a zod schema on the server) without a JSON Schema reaches the client as `z.custom<Name>()`; share the real zod schema through a package both sides import instead.

## Parity with the server

- A JSON body is never coerced; query, path, header and cookie values are, with Ajv's table (`coerceNumber`, `coerceInteger`, `coerceBoolean`, `coerceNull`, `coerceArray` in `@spinajs/client/formats`). Ids under the strict prefixes `authn.` and `authz.` are never coerced.
- A value that would become `Infinity` or `NaN` is refused, as the server refuses non-finite numbers.
- Comparisons (`const`, `enum`, `uniqueItems`) treat an own `valueOf`, `toString` or `__proto__` key as data, as the server does.
- A union in a `<Name>Coerced` schema is checked when its members are scalars, lists of one scalar type and at most one object (`Filter | null`). Give a filter one object type instead of a union of two if the client has to check it.
- A generated schema is never stricter than the server, and where it is looser a diagnostic above names the keyword. The next section lists the exceptions.

### Hand-written schemas that differ

These forms come from a `@Schema` written by hand. Avoid them if the client has to give the same answer as the server:

- **`allOf` of closed objects, none with `type: 'object'`.** For `{ allOf: [{ properties: { a: {} }, additionalProperties: false }, { properties: { b: {} }, additionalProperties: false }] }` the server accepts `5`, because these keywords only check objects; zod refuses it. Add `type: 'object'`. `DataValidator` does not merge the closed objects of an `allOf`: for an explicit `@Schema` it refuses `{ a: 1, b: 2 }` here, with or without the `type`. Write one closed object with both properties instead.
- **`minItems` with `items` that have no `type`.** For `{ type: 'array', minItems: 1, items: { minLength: 2 } }` zod accepts `[]` without a diagnostic; the server refuses it. Give `items` a `type`.
- **`transform` in a union, or at the root of an argument.** In `{ oneOf: [{ type: 'string', transform: ['trim'], minLength: 3 }, { const: 'ab' }] }` the server gives the trimmed text to the second member and accepts `' ab '` in a body; zod refuses it. At a root the server transforms nothing, so `{ type: 'string', transform: ['trim'], minLength: 2 }` accepts `' a '` there; zod trims and refuses it. Use `transform` on a property, outside a union.

## Forms with react-hook-form

```ts
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { applyProblem } from '@spinajs/client/runtime';
import { CreateUserDtoDefaults, routeSchemas } from './generated/client.zod.js';

const form = useForm({ resolver: zodResolver(routeSchemas.users.create.body), defaultValues: CreateUserDtoDefaults });

const onSubmit = form.handleSubmit(async (body) => {
  try {
    await api.users.create(body);
  } catch (error) {
    if (!applyProblem(error, form.setError)) throw error;
  }
});
```

The resolver catches what the schema can tell before the request is sent; `applyProblem` maps the server's 400 onto the same fields. Field names, messages and which argument an error belongs to: [Reply parsing and form errors](reply-parsing-and-forms.md#form-errors).

## Related

- [Reply parsing and form errors](reply-parsing-and-forms.md): lenient schemas for replies, and the server's errors on form fields.
- [Server checks in the browser](formats.md): the same checks as single functions, without zod.
- [The generator](generator.md#errors): the diagnostics and what makes the command fail.
