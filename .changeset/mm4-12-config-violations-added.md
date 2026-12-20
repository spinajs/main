---
"@spinajs/configuration": minor
---

From the 3.x merge-up (#909): `violationsAdded()` checks a change without applying it. `FrameworkConfiguration.violationsAdded(path, value, over?)` answers the violations that merging `value` at `path` would add to the modules a schema covers there, on the tree as it is now with `over` merged in; it also works on the partial tree while a source loads.
