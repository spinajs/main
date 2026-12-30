---
"@spinajs/orm": patch
"@spinajs/orm-sqlite": patch
---

A new model that leaves a `NOT NULL` column unset is inserted when the column's default is an expression, such as `table.dateTime('PublishedAt').notNull().default().dateTime()` or an `@UpdatedAt()` column with that default: the database fills it. `insert()`, `create()` and `save()` threw `Field PublishedAt cannot be null`. A nullable column with such a default takes the default too when the converter of the column turned the missing value into `NULL`. The model does not know the value until `refresh()`, and `toJSON()` and `dehydrate()` leave a `NOT NULL` one out until then. `null` is still refused.
