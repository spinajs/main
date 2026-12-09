---
"@spinajs/orm": major
"@spinajs/orm-sql": major
---

A where call carries its own connector: `orWhere()` no longer leaves an `OR` pending for the next statement when it adds none (`orWhere(null)`, a dotted relation column). `orWhere({ a, b })` compiles to `OR ( a = ? AND b = ? )` instead of dropping the `OR`. `orWhere('Rel.Col', v)`, a dotted column inside a group and on an update or delete throw `InvalidArgument`. `IWhereBuilder.Op` is removed. The catch-all overloads of `where`, `orWhere` and `andWhere` accept `null` and `undefined`, the documented no-op.

These chains return other rows than before:

- `where('a', 1).orWhere(null).where('b', 2)` (also `orWhere(undefined)`): before `WHERE a = ? OR b = ?`, now `WHERE a = ? AND b = ?`.
- `where('x', 0).orWhere({ a: 1, b: 2 }).where('y', 3)`: before `WHERE x = ? AND a = ? AND b = ? AND y = ?`, now `WHERE x = ? OR ( a = ? AND b = ? ) AND y = ?`. With one key, `where('x', 0).orWhere({ a: 1 })`: before `x = ? AND a = ?`, now `x = ? OR a = ?`.
- `where('Sku', 'A').orWhere('Order.Total', 10).where('Qty', 1)`: before it populated `Order` filtered by `Total`, and ORed the next statement (`Sku = ? OR Qty = ?`); now `orWhere()` with a dotted column throws `InvalidArgument` and adds nothing.

A where group that holds an aggregate column condition throws `InvalidArgument` when it compiles (`@spinajs/orm-sql`): the group used to drop that condition, and `orWhere()` with an object now builds such a group. `where('Id', 1).orWhere({ client_id: 1, Total: 10 })` with `Total` an aggregate column would otherwise compile to `WHERE Id = ? OR ( client_id = ? )` and return every order of the client.

These throw `InvalidArgument` where they threw a `TypeError` (`populate is not a function`): a dotted column inside a `where(function () { ... })` group, and on an update or a delete.

Major: rows change for the chains above, a call that compiled now throws, and a public member (`IWhereBuilder.Op`) is removed.
