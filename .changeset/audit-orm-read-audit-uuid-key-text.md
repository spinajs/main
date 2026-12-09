---
"@spinajs/audit-orm": major
---

`@AuditReads` names a read row by its key passed through the key column's converter, so the read of a `@Uuid()` row is recorded under the dashed uuid that `row.audit()` and `Model.audit().of()` look up, instead of the hex of its 16 bytes, which those lookups never found. Changed for every key with a converter: the read is recorded under the key as the model holds it, the value `row.audit()` looks up: a `@Uuid()` key as the dashed uuid, a `@Json()` key as its parsed value (an array as its items joined with `:`, a string without quotes). Keys without a converter, and keys whose converter gives no subject text (a `@DateTime()` key), record what they did. Records already written keep the old id. Reads recorded before keep their hex subject id; a reader that looked for new reads under the hex must look for the dashed uuid.
