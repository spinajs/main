---
"@spinajs/orm": major
"@spinajs/orm-sql": major
---

An aggregate column condition inside a where group or a join callback throws `InvalidArgument` when the query compiles, instead of being dropped. An `orWhere()` written between two conditions of which one compiles into `HAVING` and the other into `WHERE` throws `InvalidArgument` at the call, instead of becoming `AND`.

What an application sees, with `Total` an aggregate column:

- `where(function () { this.where('Total', '>', 10); })`: before, the group compiled empty and the query returned every row; now it throws.
- `where('Id', 1).orWhere('Total', 10)` and `where('Total', 10).orWhere('Id', 1)`: before `WHERE Id = ? HAVING Total = ?` (both conditions must hold); now the `orWhere()` call throws and adds nothing.
- `where('Id', 1).where('Total', 10).orWhere('Total', 20)` still compiles to `WHERE Id = ? HAVING Total = ? OR Total = ?`.

Major: queries that ran now throw.
