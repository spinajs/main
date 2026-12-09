---
"@spinajs/compiler-api": patch
---

`spinajs.compilerPlugins` matches only package names: a dependency key such as `@spinajs/../other` starts with a trusted scope but reaches another folder, so it is never trusted and its compiler plugin is never imported.
