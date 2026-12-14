# @spinajs/compiler-api

The contract between `@spinajs/compiler` and the compiler plugins that framework packages will ship. `@spinajs/compiler` depends on this package. This package depends only on `typescript` and `@spinajs/manifest`.

**Status:** the compiler runs no plugins yet. This release holds the contract and the types the compiler already uses. The plugin guide will follow in [docs/compiler/plugins.md](../compiler/plugins.md).

## What it holds

| Export | What it is |
| --- | --- |
| `ts` | The TypeScript module the compiler analyzes with. A plugin must use this one, never its own copy. Lint enforces it: a value import of `typescript` is an error in `packages/compiler/src` and in `packages/*/src/compiler/`. |
| `docText()`, `readFragment()` | `docText()` turns a doc comment into LF text, so a CRLF checkout gives the same manifest. `readFragment()` reads a dependency's manifest fragment, or returns `undefined` when the file is missing, is not JSON, has another manifest version or does not validate. |
| `CompilerPlugin`, `PluginContext`, `PluginOutput`, `EntryHooks`, `SchemaHooks`, `MarkerReader` | The plugin contract: what a plugin declares and what it receives. |
| `defineCompilerPlugin()`, `isCompilerPlugin()`, `pluginProblem()`, `API_STAMP` | `defineCompilerPlugin()` stamps a plugin with the identity of the loaded copy of this package. A plugin built against another copy is refused, and the refusal names both copies. |
| `readPluginList()`, `packageList()`, `DEFAULT_COMPILER_PLUGINS`, `NO_PACKAGES`, `PackageList` | `package.json#spinajs.compilerPlugins` of the analysed package: the package names and scope globs (`@acme/*`) whose compiler plugins may run. Unset means `["@spinajs/*"]`. A pattern that is neither a package name nor a scope glob, or a setting that is not a list of strings, throws. |
| `SECTIONS`, `OBJECT_SECTIONS`, `isSectionName()`, `isArraySectionName()`, `isSectionRef()`, `sectionOf()`, `refsOverlap()` | The manifest sections a plugin may write: list sections and keyed object sections. Each object section has an empty value and a rule for when it counts as present. The functions read section paths such as `authz.entryPoints`. |
| `DoctorRule`, `DoctorContext`, `diagnostic()`, `configAt()` | The types and helpers of a `spinajs doctor` rule. |
| `JsonSchema`, `DeriveOptions`, `DeriveContext`, `TypeHandler`, `schemaDiagnostic()` | The types of the schema derivation. |
| `resolveAlias()`, `unwrapExpression()`, `baseChain()`, `classChain()`, `ownMethodOf()` | Symbol and class helpers. `resolveAlias()` follows an import alias to the declared symbol. `baseChain()` lists the base types nearest first; for a class it follows only the `extends` clause, not the bases of an interface merged into the class. |
| `decoratorsOf()`, `declaredDecorator()`, `decoratorOrigin()`, `originOf()`, `isFunctionOf()`, `programDeclares()`, `DecoratorInfo` | Find a decorator or a function by the name and the package that declare it, whatever name it is imported under. |
| `literalValue()`, `initializerOf()`, `calleeName()`, `identifierName()`, `propertyNameText()`, `propertyInitializer()`, `isArrayOfType()`, `LiteralContext` | Read a value written in the source without running it. A variable counts only when it is a `const`: a `let` or `var` may be reassigned before the value is read. |
| `owningPackage()`, `declaringPackage()`, `isDeclaredIn()`, `baseClassOf()`, `extendsFrameworkClass()`, `isSymbolKeyed()`, `OwningPackage` | The package that declares a node, and a base class matched by its name and its declaring package, so a user class of the same name does not count. |
| `createMarkerReader()`, `markerValues()`, `MARKER_TAG`, `MarkerReader`, `MarkedType` | Read the `@spinajs <role> [value]` JSDoc markers framework packages write on their declarations. A marker counts only when the plugin list (`spinajs.compilerPlugins`) matches the package that declares it. |
| `isAwaitable()`, `isAsyncIterable()`, `isReference()`, `NULLISH` | Type shape tests. |

## Example

```ts
import { defineCompilerPlugin } from '@spinajs/compiler-api';

// An object literal: the stamp is added by spreading the plugin.
export default defineCompilerPlugin({ name: 'my-package' });
```
