# log-common recipes

Task-first guides for code that builds on the shared logging contracts instead of `@spinajs/log`: libraries that log and measure, and log targets published as their own packages. For logging inside an app, see the [log recipes](../../log/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Log and measure from a library without depending on `@spinajs/log`](01-log-from-a-library.md) | A reusable package should log and record timings, and leave targets, rules and metric sinks to the app |
| [Package a log target that apps enable by name](02-package-a-log-target.md) | Several apps must ship logs to one destination through a tested, batched target with its own package |
