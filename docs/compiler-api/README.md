# `@spinajs/compiler-api`

The contract between `@spinajs/compiler` and the compiler plugins of other packages: what a plugin declares, what it receives, and helpers to read TypeScript source without running it. A plugin author imports it. An application does not.

## Install

List it as a **peer** dependency, so that the plugin and the compiler load the same copy. A plugin built on another copy is refused ([The stamp](01-plugin-contract.md#the-stamp)).

```json
{
  "name": "@acme/audit",
  "spinajs": { "compiler": "lib/compiler/index.js" },
  "peerDependencies": { "@spinajs/compiler-api": "^4.0.0" },
  "devDependencies": { "@spinajs/compiler": "^4.0.0", "@spinajs/compiler-api": "^4.0.0" }
}
```

It depends on `typescript` and `@spinajs/manifest` only.

## Features

| Feature | What it does |
| --- | --- |
| [The plugin contract](01-plugin-contract.md) | Declare a plugin and the sections it fills, read a dependency's fragment, add doctor rules |
| [Source helpers](02-source-helpers.md) | Match a name to the package that declares it; read literal values, base classes, markers |

## Quick start

```ts sample title="src/compiler/index.ts"
import { declaredDecorator, defineCompilerPlugin, literalValue, ts } from '@spinajs/compiler-api';

export default defineCompilerPlugin({
  name: '@acme/audit',
  analyze(ctx) {
    for (const file of ctx.sourceFiles) {
      for (const node of file.statements) {
        const audited = ts.isClassDeclaration(node) ? declaredDecorator(node, '@acme/audit', ['Audited'], ctx) : undefined;
        if (!audited) continue;
        const reason = literalValue(audited.decorator.args[0], ctx);
        if (reason === '') ctx.warn('ACME001', '@Audited needs a reason', node);
      }
    }
  },
});
```

## Not in this package

It holds types and functions only. It does not find, load or run plugins: `@spinajs/compiler` does that during `spinajs build` and `spinajs doctor`. How to write and allow a plugin is in [Compiler plugins](../compiler/06-compiler-plugins.md); this folder describes the API that page uses.

## Who uses it

| User | What it takes from here |
| --- | --- |
| `@spinajs/compiler` | The TypeScript module, the section list and the helpers its own steps are written with. It passes the `PluginContext` to each plugin |
| A package that ships a compiler plugin | `defineCompilerPlugin()`, `ts` and the [source helpers](02-source-helpers.md) |
| A package or script with rules for `spinajs doctor` | `DoctorRule`, `diagnostic()`, `configAt()` |

[`@spinajs/ai-tools`](../ai-tools/06-compiler-plugin.md) is the one `@spinajs` package that ships a plugin: it writes the manifest section `aiTools` and brings the `AIT` rules of `spinajs doctor`. What the other framework packages need is built into the compiler.

## Related packages

- [`@spinajs/compiler`](../compiler/README.md): loads plugins and runs them, `analyzePackage()` for a plugin's tests.
- [`@spinajs/manifest`](../manifest/README.md): the types of the entries a plugin returns.
