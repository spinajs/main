# The plugin contract

The types and functions a compiler plugin is declared with, and the ones the compiler uses to check it. What each member of a plugin and of its context does: [What a plugin declares](../compiler/06-compiler-plugins.md#what-a-plugin-declares).

## The stamp

`defineCompilerPlugin(plugin)` returns the plugin with `api: API_STAMP`. `API_STAMP` is one frozen object per loaded copy of this package: `{ version, file, typescript }`. The compiler accepts a plugin only when its `api` is the same object.

| Export | Meaning |
| --- | --- |
| `CompilerPlugin` | The type of the object you write and pass to `defineCompilerPlugin()` |
| `defineCompilerPlugin(plugin)` | Returns a `DefinedCompilerPlugin`. The members are copied with a spread, so pass an object literal: methods of a class instance get lost |
| `API_STAMP` | The `CompilerApiStamp` of this copy |
| `isCompilerPlugin(value)` | `true` when `value` was built on this copy |
| `pluginProblem(value)` | Why it was not, or `undefined`. For another copy it names version, file and TypeScript version of both |

Two copies are loaded when a plugin has `@spinajs/compiler-api` in `dependencies` and the package manager installs it twice. `spinajs build` then reports [PLG003](../compiler/diagnostics/PLG003.md). Make it a peer dependency.

`ts` is the TypeScript module of the compile. Use it in place of `import ts from 'typescript'`, for types too: node kinds are numbers that differ between versions. In the SpinaJS repository lint enforces it: any import of `typescript` is an error in `packages/compiler/src` and in `packages/*/src/compiler`.

## Sections

`SECTIONS` maps every section a plugin may fill to `'list'` or `'object'`, in the order a fragment writes them. The names and keys are listed under [Sections](../compiler/06-compiler-plugins.md#sections).

| Type | Meaning |
| --- | --- |
| `PluginSections` | The fragment without what the compiler owns: `manifestVersion`, `package`, `diagnostics`, `schemas`, `scanFiles` |
| `SectionName`, `ArraySectionName`, `ObjectSectionName` | Any section, a list section, `'authz' \| 'tenancy'` |
| `SectionKey`, `SectionRef` | `'authz.entryPoints'`; a section or such a key, as `writes` and `reads` take them |
| `EntryOf<S>` | The entry type of a list section: `EntryOf<'models'>` |
| `ObjectSection<S>`, `PluginOptionalKeys`, `RequiredKeys<T>` | An object section as plugins fill it: its required keys and the optional ones listed here |
| `ListSections`, `KeyedSections`, `PluginOutput` | What `analyze` returns: whole lists, object sections by key |
| `EntryHooks` | The type of `amend` and `publish`: one function per list section |

| Function | Meaning |
| --- | --- |
| `isSectionName(value)`, `isArraySectionName(value)`, `isObjectSectionName(value)` | Type guards for a section name |
| `isSectionRef(value)` | Also `true` for a key: `isSectionRef('tenancy.reaches')` |
| `sectionOf(ref)` | The section of a reference: `'authz.flow'` gives `'authz'`. Throws for a name that is no section |
| `refsOverlap(a, b)` | Whether two references can name the same data: `'authz'` overlaps `'authz.flow'`, `'authz.flow'` does not overlap `'authz.ignores'` |

`OBJECT_SECTIONS` holds an `ObjectSectionRule` for `authz` and `tenancy`: `empty()` gives each required key its empty value, `present(section)` says whether the section is written at all, and `optional` lists the keys that are left out while empty.

## The plugin list

`package.json#spinajs.compilerPlugins` of the analysed package decides which plugins run and whose markers count.

| Export | Meaning |
| --- | --- |
| `readPluginList(packageRoot)` | The `PackageList` of a package. `DEFAULT_COMPILER_PLUGINS`, which is `['@spinajs/*']`, when the key is not set. Throws when it is not a list of strings, or there is no readable `package.json` |
| `packageList(patterns)` | A `PackageList` from names and scope globs. Throws for anything else, such as `*` or `@acme/audit-*` |
| `PackageList` | `patterns`, and `matches(packageName)`. A name that is no valid package name, such as `@acme/../evil`, never matches |
| `NO_PACKAGES` | The empty list: matches nothing |

## Read a dependency's fragment

In a plugin use `ctx.dependencyFragment(name)`. Outside one, `readFragment(path)` reads and validates a `manifest.fragment.json`. It returns `undefined`, without a reason, when the file is missing, is not JSON, was written for another manifest version or does not match the schema.

## Doctor rules

`DoctorRule` is `{ code, describe, run(manifest, ctx) }`; `run` returns the findings.

| Export | Meaning |
| --- | --- |
| `diagnostic(code, severity, message, source?)` | Builds one finding. Pass the `source` of the manifest entry, so that the report names file and line |
| `configAt(config, path)` | Reads `'http.server.port'` from a plain object; `undefined` when a part is missing |

`DoctorContext`, the second argument of `run`:

| Member | Meaning |
| --- | --- |
| `config?` | The merged configuration, only with `spinajs doctor --config` |
| `cwd` | The app folder |
| `fileExists(path)` | Whether a file is there |
| `fragmentMtime(pkg)`, `libMtime(pkg)` | Times of a package's fragment and of its compiled code, or `undefined` |
| `sqlDialects?` | `spinajs.orm.dialects` of the app's `package.json` |
| `ownPackages?` | `spinajs.doctor.ownPackages` of the app's `package.json` |

How to run rules from a script: [Doctor API](../compiler/09-doctor-api.md).

## Schema types

For the `schema` member of a plugin ([Schema hooks](../compiler/06-compiler-plugins.md#schema-hooks)):

| Export | Meaning |
| --- | --- |
| `SchemaHooks`, `TransparentWrapper` | The three hooks; what `wrapper()` returns: `{ name, payload? }` |
| `TypeHandler` | `(ctx, type) => JsonSchema \| undefined`. `undefined` lets the next handler try |
| `DeriveContext`, `DeriveOptions` | What a handler receives. Call `ctx.derive(ctx, innerType)` for a nested type |
| `schemaDiagnostic(ctx, code, severity, message)` | Reports `SCH001`, `SCH002`, `SCH004`, `SCH005` or `SCH006` at the node being derived. It adds the declaring package when the type comes from another one |
| `JsonSchema` | An object of JSON Schema keywords |

```ts
// @acme/money: the class Money is a decimal string in JSON
schema: {
  handlers: [
    (ctx, type) => (extendsFrameworkClass(ctx.checker, type, 'Money', '@acme/money') ? { type: 'string', pattern: '^-?\\d+\\.\\d{2}$' } : undefined),
  ],
},
```

## Related

- [Compiler plugins](../compiler/06-compiler-plugins.md): write, allow and test a plugin
- [Source helpers](02-source-helpers.md)
