---
"@spinajs/cli": major
"@spinajs/compiler": minor
---

`spinajs build --fail-on-warning` and `spinajs doctor --fail-on warning` now fail only on a warning of the app: one with no source, or whose source is the app or a package `spinajs.doctor.ownPackages` lists. A warning whose source is another installed package is still printed, ending with `(from package <name>)`, and the summary counts it apart (`0 error(s), 0 warning(s), 0 info, 3 package warning(s)`). Before, a freshly generated app failed both commands on warnings from `@spinajs/configuration` and `@spinajs/testing` (`CFG010`) and on conditional registrations inside framework packages (`CFG003`), which the app cannot fix. An error still fails both commands wherever its source is. A workspace app lists its own libraries in `spinajs.doctor.ownPackages` (`["@acme/*"]`) to keep their warnings failing the gate; `["*", "*/*"]` restores the old strict gate.

`doctor --format json` marks such a finding with `"fromPackage": true` and adds `packageWarning` to `summary`, whose `warning` now counts the app's warnings only. `doctor --format github` gives such a finding no `file=` part, since its path is relative to the package, and names the package and file in the message.

`@spinajs/compiler` exports `ownFinding(manifest, ownPackages?)`, `readOwnPackages(appRoot)`, `summaryText(summary)`, `packageMark(diagnostic, own)` and the `DiagnosticSummary` type; `summarize()` and `formatDiagnostics()` take an optional `own` predicate, and `summarize()` returns `packageWarning`.
