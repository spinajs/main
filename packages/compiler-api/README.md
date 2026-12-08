# `@spinajs/compiler-api`

The contract between `@spinajs/compiler` and the compiler plugins of framework packages: `defineCompilerPlugin`, the plugin and context types, the `ts` every plugin must use, and the manifest section table. It also holds the doctor and schema types and the TypeScript helpers (symbols, decorators, literals, packages, markers) the compiler uses. The compiler runs no plugins yet. See [docs/compiler-api](../../docs/compiler-api/README.md).

`@spinajs/compiler` depends on this package; this package depends only on `typescript` and `@spinajs/manifest`.
