# hooks recipes

Task-first guides to `@spinajs/hooks`: adding rules to actions other packages run, making your own operations hookable, observing whole families of actions, and testing all of it.

| Recipe | Use it when |
| --- | --- |
| [Add a rule to an action a package already runs](01-add-a-rule-to-a-package-action.md) | A sign-up, upload or admin operation of a SpinaJS package needs your own refusal or adjustment |
| [Make your own operation hookable](02-make-an-operation-hookable.md) | Other modules or deployments should add rules to your service without changing it |
| [Time and alert on a whole family of actions](03-observe-a-family-of-actions.md) | You want durations, failure counts or alerts for every action under a prefix |
| [Test hooks and hookable actions](04-test-hooks.md) | A test must prove what a hook refuses or changes, or how a service answers a refusal |
