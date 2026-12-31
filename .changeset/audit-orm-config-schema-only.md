---
"@spinajs/audit-orm": patch
---

`audit.seal`, `audit.ship` and `audit.queue` are checked and defaulted by their schemas at boot only: a repeated `audit.seal.keys` id and an unknown key under `audit.queue` now fail the boot with `InvalidConfiguration` instead of failing the sealer or being dropped.
