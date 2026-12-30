---
"@spinajs/orm": patch
---

`getOrCreate(null, data)` finds a row by a composite unique key, for a unique constraint as well as a unique index: `Page.getOrCreate(null, { TenantId: 2, Slug: 'about' })` returns that page or creates it. When the table has a composite unique key and `data` carries neither the primary key nor any unique key in full, the call throws `InvalidArgument` that names the columns. Add the missing columns to `data`; on a tenant model whose key includes the tenant column that is the tenant id, also inside a tenant scope.

MySQL is the exception, unchanged: its table info does not say which columns form a composite key. Each member that is not part of the primary key is required there (`InvalidArgument: value cannot be undefined`, without the column names), and a member that is part of the primary key is matched only when `data` carries it. Pass every column of the key.
