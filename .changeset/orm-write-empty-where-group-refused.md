---
"@spinajs/orm": major
---

An update or a delete whose where clause holds only groups that end with no condition (`where(function () {})`, at any depth) rejects with `InvalidArgument` before anything is sent. The groups compiled to nothing, so such a delete removed every row of the table, or every row of the tenant in tenancy row mode. `whereNot(function () {})` alone, which matched no row, is refused too. An empty group beside a condition is dropped as in a select. A write without `where()` keeps its rules: `Model.destroy()` and every update are refused, `driver.del()` deletes every row.
