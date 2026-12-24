# Building without decorator metadata

An app that boots in [`prefer` or `require` mode](04-runtime-modes.md#modes) can compile with `"emitDecoratorMetadata": false` (`experimentalDecorators` stays on). Set it in the tsconfig `spinajs build` reads: `classProperties` is recorded only then. The compiler records what the metadata would have held (see [Runtime types](../compiler/README.md#runtime-types)).

## At boot

- `@spinajs/configuration` imports every class `classProperties` names, at the end of `Configuration.resolve()`, so the first resolve of a sync service stays sync. A class that cannot load fails the boot in `require` and is logged in `prefer`. These imports are the one thing a build without metadata does earlier than a build with it: a class file that resolves `Configuration` with a top-level `await` would wait for itself.
- `@spinajs/http` types each argument whose `RuntimeType` is missing before the routes are built, so validation, the scalar schemas and DTO hydration behave as with metadata. `@spinajs/http-socket` does the same for `@Payload` and `@FromDI()` before the handlers register. Both fill a copy: the class descriptor stays as decorated, several boots in one process do not share what they filled, and the routes a boot serves are `BaseController.Routes`.
- A route a controller inherits is on the controller's own entry: the compiler records it there with the subclass's path and types. For a manifest built before that, the runtime looks it up along the class chain, in `controllers` and then `controllerBases`. Request validation finds it the same way, with metadata too. Socket handlers are recorded the same way, on the socket controller's own entry; for an older manifest the runtime merges them from `socketControllerBases`, for types, derived payload schemas and contract checks.
- `@spinajs/di` collects every property decorated without metadata. After `Configuration`, after the controllers load, in `Orm.resolve()` and before socket handlers register, a `require` boot fails listing every one the table lacks, and `prefer` logs a named error for each. That is the signal for a build compiled without metadata from a tsconfig that says otherwise. A class that loads later still fails when its owner is resolved. The list is process-wide, as decorators are, and the table belongs to one manifest: a test process with classes its manifest does not list, or two apps with different manifests in one process, call `forgetPendingProperties(owner?)` from `@spinajs/di` before the boot (see [createTestApp](../testing/01-create-test-app.md#building-without-decorator-metadata)).
- `@spinajs/di` records an `@Autoinject()` or `@LazyInject()` property as pending. When the owner is resolved, the container asks the property type resolver that `@spinajs/configuration` registers with the manifest decision, for the type and for whether the property is a list: `@Autoinject(X)` on an array or `Map` property injects the list, as with metadata.
- `resolveTypeRef(ref, manifest)` imports every referenced file through `manifestFileFor` (root containment), memoised per manifest.

## When the manifest has no answer

| Case | `require` | `prefer` | `off`, or no manifest |
| --- | --- | --- | --- |
| A route argument, `@Payload` or `@FromDI()` it cannot type, or whose entry describes another argument | fails the boot, with the reason when the compiler recorded one | logs a named error, stays untyped | logs a named error, stays untyped (a `@Payload` is read as a plain object) |
| An `@Autoinject()` / `@LazyInject()` property the table does not list | fails the boot, listing them | logs a named error at boot; `ResolveException` when the owner is resolved | `ResolveException` when the owner is resolved |
| An `@Autoinject(X)` / `@LazyInject(X)` property the table does not list | fails the boot, listing them | logs a named error at boot, injects one instance, even for a list | injects one instance, even for a list |
| A property with a row but no type: a decorator of your own that names no class, a class the manifest cannot name | fails the boot, listing them | logs a named error at boot; `ResolveException` when the owner is resolved | `ResolveException` when the owner is resolved |
| An `@Autoinject(X)` / `@LazyInject(X)` list resolved before `Configuration` | fails the boot, listing them | logs a named error at boot, keeps the one instance | injects one instance |
| Two classes of one name, in any packages, that declare the property differently | `ResolveException` | `ResolveException` | |

The runtime knows a class by name alone. Two classes of one name that declare a property alike are fine; rename one otherwise, or pass the type to the decorator.

An argument of a kind that never reads its type (`@Req`, `@Res`, `@Ip`, `@RequestId`, `@UserAgent`, `@Referer`, `@RawBody`, `@AcceptType`, `@RequestStream`, `@ContentDigest`), or whose type `@Type(X)` sets, never fails a boot: an annotation the manifest cannot name records `Object`. Any other argument typed by a class of a package without a manifest fragment, such as luxon's `DateTime` on `@Query()`, fails `require`: name the class with `@Type(DateTime)`.

## Order: `Configuration` comes first

The manifest is read inside `Configuration.resolve()`, and the property types are ready when it returns. A class with a property that names no type cannot be resolved before that, in any mode: not a `Bootstrapper`, which the entry point resolves first, nor a class your `main` resolves before `Configuration`, nor a `ConfigurationSource`. Such a class throws `ResolveException` saying so. Pass the type to the decorator (`@Autoinject(Dep)`), or resolve `Configuration` first.

A type passed to the decorator works at any time for a single class only. Whether a property is a list comes from the manifest too, so `@Autoinject(Plugin) list: Plugin[]` resolved before `Configuration` gets one instance. The check after `Configuration` then fails a `require` boot, or logs a named error in `prefer`, naming the property. Resolve `Configuration` first, or state the list with `@Autoinject(Array.ofType(Plugin))`.

## Models

Models work too. `@HasMany`, `@HasManyToMany`, `@Virtual` and `@JunctionTable` read the class the property declares from `classProperties` when a relation is first built, because a model file loads before the boot. `@AutoinjectService` is typed like `@Autoinject()`. Two things stay different without metadata:

- `@CreatedAt`, `@UpdatedAt`, `@SoftDelete`, `@Archived`, `@DateTime`, `@Bool` and `@Set` use the type only to refuse a wrong one when the class is defined. Without metadata that check does not run: `@Bool() x: string` loads, and gets the boolean converter.
- A property under a decorator of your own has a row with its list shape and no type, because the compiler knows the decorators by name. A wrapper around `Autoinject(Dep)` works, a list too. A wrapper that names no class fails a `require` boot saying so, and in `prefer` logs a named error and throws `ResolveException` when its owner is resolved or a relation is first built. A relation's wrapper has no type to pass: put `@HasMany` back on the property.

Relations read the root container, as the ORM does elsewhere, so an app in an isolated child container with its own manifest needs `withManifest` to hold it in root.

## How it is tested

`packages/compiler/test/e2e/boot-from-manifest.test.ts` boots `app-basic` compiled with `emitDecoratorMetadata: false` in `require`, in a separate process, and compares what it serves with the build that has metadata. `orm-no-metadata.test.ts` does the same for a timestamped model with relations against sqlite.

## Related

- [Runtime types](../compiler/04-runtime-types.md): what the compiler records.
- [Injection decorators](../di/03-injection-decorators.md): `@Autoinject()` and `@LazyInject()`.
