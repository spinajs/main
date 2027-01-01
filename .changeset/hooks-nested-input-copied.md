---
"@spinajs/hooks": major
---

Hooks get a copy of an action's input all the way down. A write into nested data under a key the action does not declare mutable now throws a `TypeError`, which fails the hook, where it used to change the action's own data. Nested data under a mutable key is a copy the hook may write; a value the action passed frozen is not copied and can only be replaced. A class instance, such as an ORM model, is passed as it is, and without a matching hook nothing is copied.

`RunOptions` has two new options. `output` makes what `after` hooks see from a result that holds more than they may see. `onRefused` answers a run that one of the action's own `before` hooks refused or broke, in place of `ActionRefused` or `ActionHookFailed`; it is not called for an error of the action itself.
