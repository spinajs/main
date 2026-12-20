---
"@spinajs/compliance": patch
---

The package exports `EvidenceSource`, `collectEvidence`, the controls, `writeEvidence` and the data types of the sections, and no longer the built-in sources (`AccessMatrixSource` and the others) or their helpers (`manifestPolicy`, `accessMatrix`, `entryPointRows`). The sources still register themselves with DI when the package loads. A patch: the package has not been published yet, so no released consumer can import what this removes.
