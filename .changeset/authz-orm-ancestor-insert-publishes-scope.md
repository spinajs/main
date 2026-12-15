---
"@spinajs/authz-orm": patch
---

`@spinajs/authz-orm`: inserting a resource that existing rows already name as their `@Parent` now publishes a `scope:` change for those rows. Their ancestors change with the insert, and before this a decision cached for them (or a list cached under the plan's tags) kept the ancestry they had without the parent. An upsert publishes the adopted rows only for the parents it created; a parent it kept keeps its children's ancestors.
