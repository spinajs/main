---
"@spinajs/intl-orm": patch
---

`IntlQueryMiddleware` is registered with `when: forQueries({ models, methods: [QueryMethod.SELECT] })`, where `models` accepts a model with a `@Translate()` column or a relation. Inserts, updates, deletes, schema builders, raw and model-less queries, and selects of other models no longer hold it; it translates the same selects as before. `beforeQueryExecution()` keeps its own model and select checks, so a subclass registered with `@Injectable(QueryMiddleware)` without the condition (it does not inherit it) behaves as before.
