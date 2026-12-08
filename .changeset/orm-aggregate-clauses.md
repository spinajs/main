---
"@spinajs/orm": major
---

An `orWhere()` written between two conditions of which one compiles into `HAVING` and the other into `WHERE` throws `InvalidArgument` at the call, instead of becoming `AND`. (A where group that holds an aggregate condition is refused since the no-pending-connector change.)

What an application sees, with `Total` an aggregate column:

- `where('Id', 1).orWhere('Total', 10)` and `where('Total', 10).orWhere('Id', 1)`: before `WHERE Id = ? HAVING Total = ?` (both conditions must hold); now the `orWhere()` call throws and adds nothing.
- `whereExist('Items', fn).orWhere('Total', 10)`: before `WHERE EXISTS ( ... ) HAVING Total = ?`; now the call throws.
- `where('Sku', 'A').orWhere('Qty', '>', 3).orWhere('Sku', 'C')` in a populate callback, `Qty` an aggregate: before `WHERE ( Sku = ? OR Sku = ? ) ... HAVING Qty > ?`; now the `orWhere('Qty')` call throws.
- `where('Id', 1).where('Total', 10).orWhere('Total', 20)` still compiles to `WHERE Id = ? HAVING Total = ? OR Total = ?`.

Major: queries that ran now throw.
