---
"@spinajs/workflow": minor
---

Two different `@Workflow` classes with one class name, such as version 1 and version 2 that are both called `Order`, are refused when the workflow registry starts: the first `start()` and the boot of the worker fail with an `InvalidArgument` that names both. The container knows a class by its name, so until now the code of one of them ran for both.

What to do: rename one of the two classes. Nothing stored holds the class name; the name and the version given to `@Workflow` stay. An instance that already ran the code of the other class may end with `NonDeterminismError` after the rename, because its journal does not match the code of its own version. Look for unfinished instances of these workflows before you deploy, and cancel or start again those that must not fail.
