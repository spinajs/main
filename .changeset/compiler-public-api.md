---
"@spinajs/compiler": patch
---

`@spinajs/compiler` exports `analyzePackage`, `buildAppManifest`, `NoAppDirs`, `runDoctor`, `createDoctorContext`, `DEFAULT_RULES`, `formatDiagnostics`, `summarize` and `generateConfigTypes`, with the types of their options and results (`AnalyzeOptions`, `BuildAppOptions`, `ManifestPolicy`, `AppDirs`, `EffectiveDirs`, `DoctorRule`, `DoctorContext`, `DoctorFormat`, `ConfigDeclarationsOptions`, `ConfigDeclarationsResult`). The extractors, the schema derivation, the flow pass, the fragment lookup and the marker helpers are no longer exported. `@spinajs/compiler/sql` is unchanged.
