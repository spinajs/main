# Runtime types

With `emitDecoratorMetadata`, TypeScript writes the type of a decorated argument into the JavaScript, and the framework reads it to convert values and to inject services. The manifest holds the same information as `ref`, so an app that boots from a manifest can be built without the metadata.

A `ref` names what the runtime imports: `{ package, file, export }`.

## Which types have a ref

Every route argument, socket `@Payload` and `@FromDI()` argument, and every `@Autoinject()` or `@LazyInject()` property that names no type. Return types, model columns and contract types have none.

| Declared type | `ref` |
| --- | --- |
| `number`, `string`, `boolean`, `bigint`, `symbol`, with their literals and enums | The global `Number`, `String` and so on: `{ package: 'global', file: '', export: 'Number' }` |
| An array or a tuple | The global `Array` |
| A global class: `Date`, `Map`, `Uint8Array`, `Buffer` | That global |
| An exported class of the package | `{ package, file: 'src/x.ts', export }` |
| An exported class of a dependency that ships a manifest fragment | `{ package, file: 'lib/x.js', export }` |
| A function type | The global `Function` |
| An interface, an object type, `any`, `unknown`, a union of different types, `typeof Foo`, a `declare class` | The global `Object` |
| `null`, `undefined`, `void` | none |

An enum gives `Number` or `String`, not the enum object.

## When a class has no ref

The entry gets a `refProblem` with the reason instead, and the runtime puts it into its error:

| Code | Reason | Fix |
| --- | --- | --- |
| [TYP001](diagnostics/TYP001.md) | The class is not exported | Export it |
| [TYP002](diagnostics/TYP002.md) | The class comes from a package without a manifest fragment, or from an ambient module such as `node:async_hooks` | Name the type in the decorator: `@Type(X)`, `@Autoinject(X)` |

Both are infos, because an app built with decorator metadata does not need the `ref`.

Arguments that never read their type get `Object` and no finding: `@Req`, `@Res`, `@Ip`, `@RequestId`, `@UserAgent`, `@Referer`, `@RawBody`, `@AcceptType`, `@RequestStream`, `@ContentDigest`, and an argument whose type `@Type(X)` sets.

## Differences from decorator metadata

The compiler looks at the checked type, the metadata at the written annotation. In these cases the manifest knows more:

| Declared | `ref` | Metadata |
| --- | --- | --- |
| `import type { Dto }`, then `dto: Dto` | the class | `Object` |
| No annotation: `page = 5` | `Number` | `Object` |
| An interface with a call signature | `Function` | `Object` |
| `@Autoinject(Plugin) all: Plugins \| null` with `type Plugins = Plugin[]` | a list is injected | one instance is injected |
| `@Autoinject(Plugin) byName: ByName` with `type ByName = Map<string, Plugin>` | a map is injected | one instance is injected |

A class declared with `declare global` that a polyfill provides at run time is the other way round: `ref` is `Object`, the metadata has the class.

## Builds without decorator metadata

A package built with `emitDecoratorMetadata: false` also gets `classProperties`: one entry per class with a decorated property, by `id` (`<package>:<class>`).

- `array` says whether the property holds a list. Aliases and `readonly T[]` count.
- `tokenRef` is the declared type, for a property under `@Autoinject`, `@LazyInject`, `@AutoinjectService`, `@HasMany`, `@HasManyToMany`, `@Virtual` or `@JunctionTable` that names no type itself.
- A property under a decorator of your own has `array` alone, because the decorator may wrap `@Autoinject(X)`.

A package built with metadata has no `classProperties`. See [Building without decorator metadata](../manifest/README.md#building-without-decorator-metadata) for the switch and its limits.

## Related

- [Route wire format](03-route-wire-format.md)
- [Schema derivation](05-schema-derivation.md)
