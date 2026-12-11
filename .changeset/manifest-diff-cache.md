---
"@spinajs/manifest": minor
---

`manifest:diff` gains a `cache` section: models that become, stop being or change as cacheable (`cacheModels`), and routes whose `CacheControl`, `NoStore` or `@ResponseCache` declarations changed. Its rows are never breaking.
