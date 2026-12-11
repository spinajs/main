---
"@spinajs/manifest": minor
"@spinajs/compiler": minor
"@spinajs/cli": patch
---

`spinajs build` records `isolation`, `column` and `rls` of `tenancy.orm` in the configuration it runs with as the new optional manifest member `tenancyDefaults` (omitted when the configuration sets none of them). Without `--config`, `spinajs doctor` now fills a tenant model's missing options from it, so TEN002, TEN003, TEN006, TEN007, TEN013 and TEN014 judge a model that is schema-mode, has another tenant column or has `rls` only by `tenancy.orm.*`; before, they assumed `row`, `tenant_id` and no `rls`. With `--config` the doctor still reads the configuration. The manifest hash changes once for an application that sets those keys.
