---
"@spinajs/configuration": minor
"@spinajs/log": major
---

Breaking: an application with a log rule that names a target `logger.targets` does not define no longer starts. `InvalidConfiguration` names the rule and the target: `logger.rules.1.target names Audti, but targets has no entry of that name (in audit.*)`. Before, the application started when the rule matched only some loggers, and each log call of such a logger threw, which could fail the request or job that logged.

Migration: correct the name in the rule, add the target, or delete the rule. This holds for a rule no logger uses too. `targets` without a `Console` need `rules` of their own, because the default rule names `Console`. A target with `enabled: false` counts as defined.

```js
// before: started, and the logger audit.roles threw
rules: [{ name: 'audit.*', level: 'info', target: 'Audti' }]
// after
rules: [{ name: 'audit.*', level: 'info', target: 'Audit' }]
```

`Configuration.set()` refuses such a rule too. Two calls need an order: `logger.targets` first and then `logger.rules` when you add a target, the other way round when you remove one. Replacing the name of a target works only in one call: `config.set('logger', { ...config.get('logger'), targets, rules })`. Without the spread that call resets `filters` and every other `logger` key to its default.

With `@spinajs/configuration-db-source`, put watched targets and rules in one `json` row with the slug `logger`, together with the other `logger` keys you set: the watch poll applies rows one by one, and refuses a rule whose target is not there yet.

A configuration schema can use the new keyword `$nameIn: '<list>'` for a value that must be the `name` of an entry in a list of the same section.
