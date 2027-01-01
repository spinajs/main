---
"@spinajs/hooks": patch
---

An `after` hook can no longer change an action's output in place. Each `after` hook gets a frozen copy of the output, nested plain data included: a write throws a `TypeError`, which is logged like any `after` hook error, and later hooks and the caller see the output the action returned. A class instance inside the output is passed as it is, and so is data that is frozen all the way down. The output is copied only when a matching hook has an `after` phase; an output that cannot be read is logged as that hook's failure.
