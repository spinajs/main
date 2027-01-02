---
"@spinajs/authz-abac": major
"@spinajs/authz-rebac": major
---

Removed `requirePolicyTransaction` of `@spinajs/authz-abac` and `requireTupleTransaction` of `@spinajs/authz-rebac`. Use `requireTransaction(record, tx, where)` of `@spinajs/authz-orm/records` with `PolicyRecord` or `TupleRecord`. `DbTupleStore.writeIn` outside a transaction now fails with the message of the other authz stores (`stores write only inside an AuthzAdmin transaction, and none is in scope`). A listener of `MemoryTupleStore.onWrite` that throws is logged and no longer fails the write.
