---
'@spinajs/email-verification-orm': major
---

`OrmEmailVerificationStore` gets the `Orm` by injection, from the container it is resolved in. It always used the one of the root container.

The `Orm` now resolves together with the store. When it cannot, because a migration is pending or the database cannot be reached, and nothing else resolved it before, `EmailVerification` does not resolve either; the check used to answer without the store. Run `npx spinajs migrate-up` before the application starts. A connection name that the `Orm` does not have still fails only the query, and the check answers.

**Breaking** for a subclass of the store: the protected `driver()` is the getter `Driver`, and the protected methods no longer take the driver as their first argument (`swap(key, oldGen, domains)`, `sourceRow(key)`, `domainsOf(gen)`, `dropGeneration(gen, failure)`, `insertSource(key, gen)`, `sourceRows()`, `deleteInBatches(table, filter)`, `deleteDeadGenerations(createdBefore)`).
