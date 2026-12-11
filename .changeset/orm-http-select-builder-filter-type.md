---
'@spinajs/orm-http': patch
---

The `filter()` that `@spinajs/orm-http` adds to the select builder is now part of the `SelectQueryBuilder` class type too, not only of `ISelectQueryBuilder`. An app that imports `@spinajs/orm-http` and passes a `SelectQueryBuilder` (from `driver.select()` or a model query) where an `ISelectQueryBuilder` is expected no longer fails with TS2741 "Property 'filter' is missing".
