---
"@spinajs/workflow": major
---

`InstanceStore` no longer takes an `OrmDriver`: the constructor is `new InstanceStore(lease, owner)`, and the `driver` property is gone. Since fenced writes run on the connection of the calling scope (`scopedWorkflowDriver()`), nothing read it; the `RowLease` holds the driver it claims on. Code that builds an `InstanceStore` itself drops the first argument.
