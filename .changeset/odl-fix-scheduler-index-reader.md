---
"@spinajs/scheduler": patch
---

Migration `Scheduler_2026_12_16_00_00_00` lists indexes through `driver.schema().tableIndexes()`, guarded by `supportedFeatures().tableIndexes`; the driver no longer has `tableIndexes()`.
