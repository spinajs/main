# `@spinajs/compiler-api`

What a compiler plugin imports: `defineCompilerPlugin`, the plugin and context types, the `ts` every plugin must use, the marker reader and the symbol, decorator and literal helpers. A plugin imports nothing else from the compiler side.

A package ships its plugin as the `./compiler` subpath and names the built file in `package.json#spinajs.compiler`. The guide is [docs/compiler/plugins.md](../../docs/compiler/plugins.md).

`@spinajs/compiler` depends on this package; this package depends only on `typescript` and `@spinajs/manifest`.
