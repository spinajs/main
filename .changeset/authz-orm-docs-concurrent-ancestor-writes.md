---
"@spinajs/authz-orm": patch
---

Documents a known limit: on PostgreSQL and MySQL, a row inserted under a parent that another transaction is moving or deleting keeps the parent's old ancestors, and a row moved while its parent moves can keep both parent chains or fail with a duplicate key. `authz:ancestors-verify` reports such rows and `authz:ancestors-rebuild` repairs them. Docs only.
