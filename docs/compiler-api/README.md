# @spinajs/compiler-api

The contract between `@spinajs/compiler` and the compiler plugins that framework packages will ship. `@spinajs/compiler` depends on this package. This package depends only on `typescript` and `@spinajs/manifest`.

**Status:** the compiler runs no plugins yet. This release holds the contract and the types the compiler already uses. The plugin guide will follow in [docs/compiler/plugins.md](../compiler/plugins.md).

## What it holds

| Export | What it is |
| --- | --- |
| `ts` | The TypeScript module the compiler analyzes with. A plugin must use this one, never its own copy. |
| `CompilerPlugin`, `PluginContext`, `PluginOutput`, `EntryHooks`, `SchemaHooks`, `MarkerReader` | The plugin contract: what a plugin declares and what it receives. |
| `defineCompilerPlugin()`, `isCompilerPlugin()`, `pluginProblem()`, `API_STAMP` | `defineCompilerPlugin()` stamps a plugin with the identity of the loaded copy of this package. A plugin built against another copy is refused, and the refusal names both copies. |
| `SECTIONS`, `OBJECT_SECTIONS`, `isSectionName()`, `isArraySectionName()`, `isSectionRef()`, `sectionOf()`, `refsOverlap()` | The manifest sections a plugin may write: list sections and keyed object sections. Each object section has an empty value and a rule for when it counts as present. The functions read section paths such as `authz.entryPoints`. |
| `DoctorRule`, `DoctorContext`, `diagnostic()`, `configAt()` | The types and helpers of a `spinajs doctor` rule. |
| `JsonSchema`, `DeriveOptions`, `DeriveContext`, `TypeHandler`, `schemaDiagnostic()` | The types of the schema derivation. |

## Example

```ts
import { defineCompilerPlugin } from '@spinajs/compiler-api';

// An object literal: the stamp is added by spreading the plugin.
export default defineCompilerPlugin({ name: 'my-package' });
```
