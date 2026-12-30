---
"@spinajs/cache-orm": patch
---

The schema that `@spinajs/cache-orm` registers when it is imported validates the `cache.orm` section and fills its defaults, those of `tagLog` included. The package ships no configuration file. A class reads a setting with `@Config('cache.orm.<key>')`.
