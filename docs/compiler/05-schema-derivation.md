# Schema derivation

The build derives a JSON Schema (draft-07) from the TypeScript type of every route argument and response, socket payload and result, queue message and model column. OpenAPI, the generated client and the request validation of a manifest boot use these schemas. `spinajs build --no-schemas` turns the derivation off.

```ts sample
export class CreateInvoice {
  /**
   * Shown to the customer.
   * @minLength 3
   */
  public Number: string;

  public Due?: Date;
}
```

gives, under `spinajs/<package>/CreateInvoice`:

```json
{
  "$id": "spinajs/billing/CreateInvoice",
  "type": "object",
  "properties": {
    "Number": { "type": "string", "description": "Shown to the customer.", "minLength": 3 },
    "Due": { "type": "string", "format": "date-time", "x-spinajs-type": "Date" }
  },
  "required": ["Number"],
  "additionalProperties": false
}
```

## How it works

1. A named class, interface or enum gets its own schema with the `$id` `spinajs/<package>/<Name>`, and other schemas point to it with `$ref`. Anonymous types and non-recursive aliases are written in place.
2. Generic arguments are part of the id: `Page<Point>` is `Page_Point`, `Page<Point[]>` is `Page_Point_Array`. Two different types with one id give [SCH005](diagnostics/SCH005.md).
3. JSDoc tags on a property add constraints, see [DTO constraints with JSDoc tags](../validation/09-dto-constraints-jsdoc.md).
4. A class with an explicit `@Schema` publishes that schema, see [Explicit schemas](#explicit-schemas).
5. A type with no JSON form gives `{}` and [SCH001](diagnostics/SCH001.md). One nested deeper than 20 levels is cut with [SCH002](diagnostics/SCH002.md).

> [!IMPORTANT]
> Switch on `strictNullChecks` in the `tsconfig`. Without it the compiler cannot see `null` in a type, so a nullable property is published as never `null`.

## Types

| Type | Schema |
| --- | --- |
| `string`, `number`, `boolean`, literals, enums | The primitive type, or `enum` |
| `Date`, luxon `DateTime` | `{ type: 'string', format: 'date-time' }` with `x-spinajs-type` `Date` or `DateTime` |
| `bigint` | A string of digits, `x-spinajs-type: 'bigint'` |
| `Decimal` of decimal.js, `Big` of big.js | `{ type: 'string', format: 'decimal' }`, `x-spinajs-type: 'Decimal'` |
| `Buffer`, typed arrays, `Blob`, Node streams | `{ type: 'string', format: 'binary' }` |
| A template literal type | A string. When every placeholder is `${string}`, a `pattern` keeps the fixed text: `` `native:${string}` `` gives `^native:` |
| An array, a tuple | `items`; a tuple has a fixed length |
| `{ [key: string]: T }` | An object with `additionalProperties` of `T` |
| A class, an interface | Its public data members, closed with `additionalProperties: false`. Private, protected and `#private` members, methods and function-typed members are left out |
| A union | `anyOf`, `enum` for literals, or `oneOf` when one property tells the members apart, with `x-discriminator` when they are named types |
| `A & B` | `allOf` of both. Each member is closed, so no value satisfies the raw schema; [manifest validation](../validation/10-manifest-validation.md) prepares it before use |
| `string & {}`, a branded `string & { __brand: 'Id' }` | The primitive type alone. So `'user' \| (string & {})` accepts any string |
| A recursive alias, `type Filter = { not: Filter } \| …` | Published under its name, so that the recursion ends in a `$ref` |
| `any`, a function, `symbol` | `{}` and SCH001 |

Well-known types match by name and declaring file, so your own class named `Decimal` is derived as a class. Validation and the generators drop the `x-*` keys.

Request objects, `@FromDI()` and uploaded files get no schema: the framework supplies the value.

Put a JSDoc comment on its own line above the member. TypeScript does not attach one written on the line of the opening brace.

## Promise and response wrappers

The response type of a route is unwrapped first:

| Declared | Schema of |
| --- | --- |
| `Promise<T>`, `Ok<T>`, `NotFound<T>` and the other response classes of `@spinajs/http` | `T` |
| A subclass with a fixed payload, `class UserReply extends Ok<User>` | `User` |
| An alias, `type OkList<T> = Ok<T[]>` or `type AsyncOk<T> = Promise<Ok<T>>` | what it passes on |
| `BufferResponse` | `Buffer` |
| `Promise<T> \| null` | `T` or `null` |
| `PagedOk<T[]> \| ExportResponse`, a list that [also exports](../http/10-responses.md) | `T[]`: a file goes only to a client that asks for its type |
| `ModelData<M>`, `ModelDataWithRelationData<M>`, also through a plain alias | the model `M` |

These have no response schema; describe them with [`@response`](diagnostics/CMP002.md) tags:

- `Ok` and `Ok<any>` without a payload type, and `Response` itself;
- `ExportResponse` without a list beside it, `ExportResponse | undefined` too;
- a generic subclass, `class MyOk<T> extends Ok<T>`;
- a union of responses, `Ok | Unauthorized`, or of a response with something else, `Ok<T> | null`.

An alias that changes the argument of `ModelData`, such as `type ListData<T> = ModelData<T[]>`, is not unwrapped and gives an empty object. Write `Promise<ModelData<Invoice>[]>`.

## Models

A class that extends `ModelBase` gives its columns and relations:

- Columns are the public data members, writable accessors included. Get-only accessors and methods are left out.
- `@Hidden`, `@Virtual`, `@Query` and `@Ignore` members are left out.
- A relation is optional: a `$ref` for `SingleRelation<M>`, an array of it for `Relation<M, O>`.
- The object is closed.

A model of a dependency is read from a `.d.ts` file, where decorators are gone. Its `@Hidden` columns could not be told apart, so the schema is an open `{ type: 'object' }` with an SCH001 info.

### Types built from a model

`Partial<M>`, `Pick`, `Omit`, `Readonly`, `Required`, a type with remapped keys and an interface that extends `M` follow the same rules per member: a `@Hidden` column stays out under a new name too. When a member cannot be traced to its declaration, as in `{ [K in 'Id' | 'Password']: M[K] }`, the object is an open `{ type: 'object' }` with an SCH001 info.

> [!WARNING]
> Two forms lose the origin of a member. `Record<keyof M, V>` publishes the name of every member of `M`, hidden columns and methods included. `M['Password']` is a plain `string` wherever it is used. Write a DTO class for data that leaves the server.

## Explicit schemas

`@Schema(…)` on a class replaces the derived schema. The entry is published under the schema's `$id` when it has one, and the derived schema is kept next to it as `x-derived`, which [SCH003](diagnostics/SCH003.md) compares.

| Argument | Published |
| --- | --- |
| A literal, or a `const` of one | The schema as written |
| A schema with a part the build cannot evaluate | The derived schema, marked `x-explicit: 'partial'`, and [SCH006](diagnostics/SCH006.md) |
| A Standard Schema such as `z.object(…)` | The derived schema, marked partial, and [SCH004](diagnostics/SCH004.md). With zod 4, export a literal `<Name>JsonSchema` from the same file to publish that instead |

A partial schema documents and types only. At run time the real `@Schema` object still validates the request.

## Related

- [DTO constraints with JSDoc tags](../validation/09-dto-constraints-jsdoc.md)
- [Manifest validation](../validation/10-manifest-validation.md)
- [Validate requests from DTO types](recipes/02-validate-requests-from-dto-types.md)
- [Schema hooks](06-compiler-plugins.md#schema-hooks) of a compiler plugin
