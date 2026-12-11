---
"@spinajs/orm": patch
---

From the 3.x merge-up: a static method of a model the Orm did not bind says which model and why (#931); a planned disconnect is logged at debug (#934); the migration tool lists the missing tables in one line (#937); the message for a driver that is not registered is fixed (#939); `orm.migrated` is emitted after a migration run (#923).
