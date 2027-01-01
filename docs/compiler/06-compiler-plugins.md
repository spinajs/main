# Compiler plugins

A compiler plugin is a module a package ships so that `spinajs build` records or checks something about that package's API in the app that uses it. The same plugin can add rules to `spinajs doctor`. Plugins run at build time only.

> [!WARNING]
> A plugin is code that runs on the build machine. Only plugins the analysed package lists in `spinajs.compilerPlugins` run. The default allows `@spinajs/*` and nothing else.

## How it works

1. `spinajs build` looks for `spinajs.compiler` in the `package.json` of the app and of every package in its [dependency closure](01-build-api.md#dependencyclosure).
2. It loads each plugin the app's `spinajs.compilerPlugins` allows. A plugin that is not allowed gives an info, [PLG001](diagnostics/PLG001.md). One that cannot be loaded gives an error, [PLG002](diagnostics/PLG002.md) to [PLG004](diagnostics/PLG004.md).
3. It orders the plugins together with the compiler's own steps: a plugin that writes a section runs before one that reads it.
4. `analyze` of each plugin reads the source and returns manifest entries, diagnostics or both.
5. `amend` adds fields to entries another plugin wrote, and `publish` removes the fields only other plugins needed.
6. The result goes into the manifest fragment of the package. `spinajs doctor` loads the same plugins for their `doctorRules`.

Plugins run for the package that is built, never for its dependencies: a dependency's facts come from the fragment it shipped.

## Write a plugin

The package names its plugin module, a path inside the package, and lists `@spinajs/compiler-api` as a peer dependency:

```json
{
  "name": "@acme/audit",
  "spinajs": { "compiler": "lib/compiler/index.js" },
  "peerDependencies": { "@spinajs/compiler-api": "^4.0.0" }
}
```

The module's default export is the result of `defineCompilerPlugin()`. `name` must be the package's name.

```ts sample title="src/compiler/index.ts"
import { configAt, declaredDecorator, defineCompilerPlugin, diagnostic, ts } from '@spinajs/compiler-api';

export default defineCompilerPlugin({
  name: '@acme/audit',

  // Build time: every class with @Audited() must have a doc comment.
  analyze(ctx) {
    for (const file of ctx.sourceFiles) {
      for (const node of file.statements) {
        if (!ts.isClassDeclaration(node) || !declaredDecorator(node, '@acme/audit', ['Audited'], ctx)) continue;
        if (ts.getJSDocCommentsAndTags(node).length === 0) ctx.warn('ACME001', `${node.name?.text ?? 'class'} is @Audited and has no doc comment`, node);
      }
    }
  },

  // `spinajs doctor`: reads the finished manifest.
  doctorRules: [
    {
      code: 'ACME002',
      describe: 'An app that uses @acme/audit configures audit.target',
      run: (_manifest, ctx) => (ctx.config && configAt(ctx.config, 'audit.target') === undefined ? [diagnostic('ACME002', 'warning', 'audit.target is not configured: audit entries are dropped')] : []),
    },
  ],
});
```

Import `ts` from `@spinajs/compiler-api`, never from `typescript`: node kinds are numbers that differ between TypeScript versions. A plugin built on another copy of `@spinajs/compiler-api` is refused with [PLG003](diagnostics/PLG003.md). The helpers of that package, such as `declaredDecorator()` and `literalValue()`, are listed in [`@spinajs/compiler-api`](../compiler-api/README.md).

## Allow a plugin

The app lists package names and scope globs:

```json
{ "spinajs": { "compilerPlugins": ["@spinajs/*", "@acme/audit"] } }
```

- The list replaces the default, so keep `@spinajs/*` in it.
- An entry is a package name or `@scope/*`. Anything else is an error, [PLG006](diagnostics/PLG006.md), and then no plugin runs.
- The same list decides whose [markers](markers.md) count.
- A package that ships a plugin for its own build lists itself.

## What a plugin declares

| Member | Purpose |
| --- | --- |
| `name` | The `package.json` name of the package that ships the plugin |
| `writes` | The sections `analyze` returns. A section that is not declared is left out, [PLG007](diagnostics/PLG007.md) |
| `reads` | The sections `ctx.sections` shows. The plugin runs after every plugin that writes one of them |
| `analyze(ctx)` | Reads the source. Returns entries by section, or nothing when it only reports |
| `amend` | One function per list section: `(entry, ctx) => entry`. May only add fields, [PLG009](diagnostics/PLG009.md) |
| `publish` | One function per list section, run last, before the fragment is written: removes fields only readers need |
| `doctorRules` | Rules for `spinajs doctor`, see [Doctor rules](#doctor-rules) |
| `schema` | How types of the plugin's package become schemas, see [Schema hooks](#schema-hooks) |

### Sections

A section is a part of the manifest fragment. Several plugins may write one **list section**; their entries are joined and sorted by source:

`services`, `values`, `controllers`, `controllerBases`, `classProperties`, `socketControllers`, `socketControllerBases`, `socketContracts`, `configModules`, `configUsages`, `models`, `migrations`, `schedules`, `commands`, `queueMessages`, `workflows`, `sqlQueries`, `sqlDialects`, `cacheModels`, `personalData`, `aiTools`.

No step of the compiler writes `aiTools`: its entries come only from plugins that declare it in `writes`.

An **object section** is written key by key, and only one plugin may write a key. `writes` and `reads` name it as `authz.entryPoints`:

| Section | Keys |
| --- | --- |
| `authz` | `resources`, `permissions`, `entryPoints`, `findings`, `ignores`, `flow` |
| `tenancy` | `models`, `entryPoints`, `escapes`, `ignores`, `reaches` |

The compiler's own steps write all of these keys, so a plugin can read them but not write them ([PLG008](diagnostics/PLG008.md)). A step appears in messages as `engine:<name>`.

### Order

- Writers of a section run before its readers. Two plugins that each read what the other writes are an error, [PLG005](diagnostics/PLG005.md).
- A plugin that amends a list runs after its writers and sees it before any amendment. A reader that does not amend sees it after all of them.
- Several amenders of one list are applied in plugin-name order.

### The context

`analyze`, `amend` and `publish` receive the same `ctx`:

| Member | Gives |
| --- | --- |
| `sourceFiles`, `packageName`, `packageRoot` | The package being built; its own files only, sorted by name |
| `program`, `checker` | The TypeScript program and its type checker |
| `sections` | What the plugin declared in `reads` and the lists it amends. Frozen: return new objects |
| `markers` | Reads [declaration markers](markers.md) of trusted packages |
| `dependencyFragment(name)` | The validated fragment of a dependency, or `undefined` |
| `sourceRef(node)`, `nodeAt(source, guard)` | From a node to the `source` of an entry, and back |
| `typeRef(type, node)` | A type reference with a derived schema. `plainTypeRef(type)` keeps the text only |
| `runtimeRef(type, node)`, `runtimeTypeFields(type, node)` | How the class of a type is imported at run time, see [Runtime types](04-runtime-types.md) |
| `publishSchema(id, schema)`, `schema(id)` | Adds a JSON Schema to the fragment, or reads one of this build |
| `once(compute)` | Runs `compute` once per plugin and build and returns the same value to every hook |
| `info`, `warn`, `error` `(code, message, node?)` | Reports a diagnostic. An error fails `spinajs build` |

## Doctor rules

A rule in `doctorRules` is an object `{ code, describe, run(manifest, ctx) }`, the same as the [built-in ones](09-doctor-api.md#write-a-rule). `spinajs doctor` runs the built-in rules first, then those of each allowed plugin.

- A rule sees the merged manifest of the whole app, not the source.
- `ctx.config` is set only with `--config`. Return nothing without it, or report from the manifest alone.
- A rule that throws gives one error `Rule <code> failed: …`, and the others still run.
- Use a prefix of your own for codes, so that nobody looks for them in the framework's list.

## Schema hooks

`schema` changes how the compiler derives a [schema](05-schema-derivation.md) from a type of the plugin's package, in every app that uses it.

| Hook | Purpose |
| --- | --- |
| `excludeMember(declaration, checker)` | `true` leaves a member out of object schemas: plumbing of a base class |
| `handlers` | Functions `(ctx, type) => schema`, or `undefined` for a type that is not the plugin's |
| `wrapper(type, checker)` | Names a type that only wraps a payload: `{ name, payload }`. The schema is the payload's |

Handlers are asked after enums, primitives and well-known types, before objects and unions. Answer only for types your own package declares.

## Test a plugin

`analyzePackage({ plugins })` runs exactly the plugins you pass, without looking in `package.json`:

```ts sample
import { analyzePackage } from '@spinajs/compiler';
import { defineCompilerPlugin } from '@spinajs/compiler-api';

const plugin = defineCompilerPlugin({ name: '@acme/audit', analyze: (ctx) => ctx.info('ACME001', `${ctx.sourceFiles.length} file(s)`) });

export async function auditFindings(fixture: string): Promise<string[]> {
  const fragment = await analyzePackage({ packageRoot: fixture, tsconfig: `${fixture}/tsconfig.json`, plugins: [plugin] });
  return fragment.diagnostics.filter((d) => d.code.startsWith('ACME')).map((d) => d.message);
}
```

Markers are still read from the packages the fixture's `package.json` allows.

`locatePlugins(packageRoot)` lists what a package would load, before the allow list is applied. A `PluginLocation` has `name`, `file`, and `problem` when `spinajs.compiler` names no path inside the package. The result is kept per root for the life of the process.

## Important behaviour

- A hook that throws gives one error per hook, [PLG011](diagnostics/PLG011.md). The build goes on and fails at the end.
- `spinajs doctor` reports a plugin that cannot be loaded as an error and runs the other rules.
- When two plugins collide or form a cycle, none of them runs. A compiler step in the collision does not run either, so its section is missing from the manifest until the error is fixed.
- [`@spinajs/ai-tools`](../ai-tools/06-compiler-plugin.md) is the one `@spinajs` package that ships a plugin: it writes the manifest section `aiTools` and brings the `AIT` rules of `spinajs doctor`. What the other framework packages need is built into the compiler.

## Best practices

- Match a decorator or function by the package that declares it, with `declaredDecorator()` and `isFunctionOf()`. A name alone also matches the app's own function.
- Put what needs the source into `analyze` and what needs the whole app into `doctorRules`.
- Commit nothing that depends on the machine, such as absolute paths or times: the manifest must be the same everywhere.

## Related

- [`@spinajs/compiler-api`](../compiler-api/README.md): the contract and its helpers
- [Declaration markers](markers.md)
- [Doctor API](09-doctor-api.md)
- [PLG codes](diagnostics/README.md)
