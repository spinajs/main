---
'@spinajs/email-verification': major
'@spinajs/email-verification-orm': major
'@spinajs/email-verification-dynamodb': major
---

`GenerationListStore` is new in `@spinajs/email-verification`: the base class of a store that fills a new generation of a list and moves a pointer to it. `OrmEmailVerificationStore` and `DynamoDbEmailVerificationStore` extend it, so both write lists in the same way.

- The ORM store waits a random time of 10 to 120 ms between its five attempts when another writer changes the same list. It used to try again at once, so with many writers at the same time more of them failed. The pause of the DynamoDB store, 20 to 80 ms, gets the same random part.
- Adding many entries of one source with one `upsertEntries()` call no longer slows down with the square of their number in the ORM store.
- The error of a list write that loses five races names the list as `block#admin` in both stores. The ORM store wrote `block|admin`.
- `storeContract` also checks that concurrent `upsertEntries()` calls to one source keep every entry. A store of your own that runs it may need a fix.

**Breaking** for a subclass of one of the two stores that overrides or calls these protected methods:

| Store | Before | After |
| --- | --- | --- |
| ORM | `swap(key, oldGen, domains)` | `swap(kind, source, old, domains)`, where `old` is the row `{ key, gen }` or `undefined` |
| ORM | version and old rows written inside `mutateSource()` | `settle(kind, source, old)` |
| DynamoDB | `readChunks(kind, source, manifest)` | `domainsAt(kind, source, manifest)` |
| DynamoDB | `settleSwap(kind, source, replaced, live)` | `settle(kind, source, old, live)` |
| DynamoDB | chunks written inside `mutateSource()` | `swap(kind, source, old, domains)` |

`mutateSource()` keeps its arguments and comes from the base class.
