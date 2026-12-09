---
"@spinajs/orm": major
---

The object form of `where()` matches related rows: a to-one relation key with an object of conditions (`{ Order: { Total: 10 } }`) and a to-many key with a list of them (`{ Items: [{ Sku: 'A' }] }`, any element) compile to a correlated `EXISTS`; an empty list matches no row. They used to bind the object as a value. `ModelDataWithRelationDataSearchable` types related rows as `Partial`, at every depth. An object that walks one table twice in a row (`{ Parent: { Parent: { Name: 'x' } } }` on a self relation) throws `InvalidArgument`, as the dotted path does.

What an application sees: `where('c', 1).orWhere({ Order: { Name: 'x' } })` was `WHERE c = ? OR order_id = ?` with the object bound (a driver error, or no row from that side), and is `WHERE c = ? OR ( order_id IS NOT NULL AND EXISTS ( SELECT * FROM orders AS orders_exists WHERE orders_exists.Name = ? AND orders_exists.Id = items.order_id ) )`. A query that ran returns more rows now (the rows it says), so the change is major.
