---
"@spinajs/configuration-db-source": patch
---

From the 3.x merge-up (#906). Breaking: the boot sync no longer rewrites Default and Watch of existing rows; an administrator's change lasts, a changed default in code reaches new rows only.

The metadata sync keeps refreshing `Group`, `Label`, `Description`, `Meta`, `Type` and `Required`; `Default` and `Watch` are written only when the row is inserted, like `Value`. To change them on existing installations, update the rows in a migration.
