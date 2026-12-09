---
"@spinajs/compiler-api": minor
"@spinajs/compiler": minor
---

A `@spinajs` marker counts only when the package that declares it is matched by `spinajs.compilerPlugins` of the analysed package (default `["@spinajs/*"]`). A marker an application writes on its own code no longer scopes a query or names a builder: the flow pass reports such queries again, and one `PLG010` info per file names the ignored markers. An application that means it lists itself: `"spinajs": { "compilerPlugins": ["@spinajs/*", "my-app"] }`. Markers are read through `createMarkerReader(checker, list)`; the free functions `declarationMarker`, `symbolMarker`, `markedType` and `typeMarker` are gone, and the flow functions (`builderOf`, `runsQuery`, `scopeOf`, `isSystemRunAs`, `summarize`, `traceQueryValues`) take the reader where they took the checker.
