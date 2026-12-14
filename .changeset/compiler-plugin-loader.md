---
"@spinajs/compiler-api": minor
"@spinajs/compiler": minor
---

The compiler finds compiler plugins: a package names its plugin module in `package.json#spinajs.compiler`, and the analysed package's `spinajs.compilerPlugins` (default `["@spinajs/*"]`) says whose plugins may run. A plugin that is not on the list is reported as `PLG001`; one that cannot be loaded, is built on another copy of `@spinajs/compiler-api`, declares an unknown section or takes part in a cycle is an error (`PLG002` to `PLG008`). Plugins are ordered by the sections and section keys they read and write. Nothing runs a plugin yet.
