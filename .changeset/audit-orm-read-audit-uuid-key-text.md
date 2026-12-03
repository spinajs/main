---
"@spinajs/audit-orm": major
---

`@AuditReads` names a read row by its key passed through the key column's converter, so the read of a `@Uuid()` row is recorded under the dashed uuid that `row.audit()` and `Model.audit().of()` look up, instead of the hex of its 16 bytes, which those lookups never found. A converter whose model value has no subject text leaves the key as before, and keys without a converter are unchanged. Reads recorded before keep their hex subject id; a reader that looked for new reads under the hex must look for the dashed uuid.
