---
"@spinajs/compliance": minor
---

New package `@spinajs/compliance`: compliance evidence generated from the manifest. `collectEvidence(manifest, window)` returns an `EvidenceBundle` with the manifest and policy hashes and one section per registered `EvidenceSource`: `access-matrix` (each role against each permission, from the manifest's policy IR through `permissionMatrix`), `entry-points` (every entry point with its access, open ones flagged) and `data-map` (`dataMap(manifest)`). A section whose input is missing is left out with a note.
