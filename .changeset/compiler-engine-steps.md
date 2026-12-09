---
"@spinajs/compiler": minor
---

`analyzePackage` runs the compiler plugins of the dependency closure (`spinajs.compiler`, filtered by `spinajs.compilerPlugins`) after its own extraction, which now runs as steps of the same pass. A plugin's lists are joined with the engine's and sorted by source; a plugin that writes a key of `authz` or `tenancy` an engine step still writes is refused (`PLG008`). New option `plugins` runs exactly the given plugins, for a package's tests of its own plugin. No fragment changes.
