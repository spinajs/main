---
"@spinajs/hooks": patch
---

An `after` hook can no longer change an action's output in place. When the output is plain data (plain objects, arrays, `Date`s, primitives), each `after` hook gets its own deep-frozen copy: a write throws a `TypeError`, which is logged like any `after` hook error, and later hooks and the caller see the output the action returned. An output that holds a class instance, or that cannot be cloned, is passed as is, because a copy would lose its prototype; an output that is frozen all the way down is passed as is too.
