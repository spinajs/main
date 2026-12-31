---
"@spinajs/log": major
---

Breaking: a log rule that names a target `logger.targets` does not define makes the first logger throw `InvalidOption`, which names the rule and the target: `No target matching rule audit.* ( wanted target(s): Audti )`. An application that logs while it starts, as an HTTP server does, no longer starts. Before, only the loggers the rule matches threw, at each log call, which could fail the request or job that logged, and performance lines were lost without a word.

Migration: correct the name in the rule, add the target, or delete the rule, also a rule no logger uses. `targets` without a `Console` need `rules` of their own, because the default rule names `Console`. A target with `enabled: false` counts as defined.

```js
// before: started, and the logger audit.roles threw
rules: [{ name: 'audit.*', level: 'info', target: 'Audti' }]
// after
rules: [{ name: 'audit.*', level: 'info', target: 'Audit' }]
```
