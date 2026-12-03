---
"@spinajs/orm": major
---

An update or a delete whose where group ends with no condition (`where(function () {})`, at any depth) rejects with `InvalidArgument` before anything is sent. The empty group compiled to nothing, so such a delete removed every row of the table, or every row of the tenant in tenancy row mode. A write without `where()` keeps its rules: `Model.destroy()` and every update are refused, `driver.del()` deletes every row.
