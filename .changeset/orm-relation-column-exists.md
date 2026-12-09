---
"@spinajs/orm": major
---

A dotted relation column (`'Order.Total'`) under `orWhere` / `orWhereNot`, inside a group or `whereAny()` branch, on an update or delete, or inside a `whereExist()` callback compiles to a correlated `EXISTS` over the relation, one per path segment, and populates nothing. At the top of a select, `where('Order.Total', v)` still populates the relation and filters inside it. A path that reaches the same table twice, or continues past a many-to-many relation, throws `InvalidArgument`.

What an application sees:

- `Item.where('Sku', 'B').orWhere('Order.Total', 10)` threw `InvalidArgument` since the no-pending-connector change (in 3.x it populated `Order`, ANDed `Total = ?` and ORed the next condition); it is `WHERE Sku = ? OR ( order_id IS NOT NULL AND EXISTS ( SELECT * FROM orders AS orders_exists WHERE orders_exists.Total = ? AND orders_exists.Id = items.order_id ) )`.
- Inside a `whereExist()` callback a has-many or many-to-many dotted column was dropped (populate on a sub-query runs nothing), so the query matched more rows; it now filters. This is why the change is major: a query that ran returns other rows.
- Inside a `whereExist()` callback a to-one dotted column was a join that ignored the related model's soft delete; the `EXISTS` applies it, so a soft-deleted related row no longer matches.
- A dotted column inside a sub-query of its own table (a self relation inside `whereExist('Parent', ...)`) throws `InvalidArgument`: its sub-query would take the same `<table>_exists` alias and compare a row with itself.
