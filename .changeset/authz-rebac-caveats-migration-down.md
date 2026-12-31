---
"@spinajs/authz-rebac": patch
---

Reverting the caveat migration drops the caveat columns of `authz_rebac_tuple`, and fails while the table holds conditional tuples.
