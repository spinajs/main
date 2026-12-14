---
"@spinajs/authz-orm": patch
---

Every class of a resource type on one table now takes the parents derived for any class there (`registerParentSource`, such as the tenant column of `@spinajs/tenancy-orm/authz`), whichever registered first. Before, a parent derived only for a class without `@Parent` was missing from the class that declares the parents: when that class registered first, `authz:ancestors-rebuild` dropped those links, a write through it did not link them, and the policy IR fragments of the two classes conflicted on `parent`. A change of a parent column is logged, and named in the policy IR, under the class whose name sorts first among the classes of the table whose own entry has the column, so the policy hash no longer depends on which class registered first, as long as the classes of the table that declare `@Parent` declare the same columns. A derived parent on a column another class of the table declares or derives as another type throws `AuthzConfigError` naming both classes.

After upgrading, run `authz:ancestors-rebuild`: rows written through the class that declares `@Parent` lack the links of such a derived parent, and so does the whole table when that class registered first and a rebuild ran. Decision replay of the period before the upgrade may miss the changes of such a parent written through that class.
