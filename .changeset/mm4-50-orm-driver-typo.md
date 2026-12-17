---
"@spinajs/orm": patch
---

From the 3.x merge-up (#939): a connection whose driver is not registered fails with `ORM connection driver <Driver> not registered` (was `not registerd`), at boot and in `Orm.addConnection()`.
