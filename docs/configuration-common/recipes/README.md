# configuration-common recipes

Task-first guides to the `${...}` templating of `@spinajs/configuration-common`: templated file paths and log lines, and variables of your own. For loading, validating and overriding configuration, see the [configuration docs](../../configuration/README.md).

| Recipe | Use it when |
| --- | --- |
| [Build file paths and log lines from `${...}` templates](01-template-paths-and-lines.md) | A file name or line needs the date, an environment variable, an OS directory or per-call values |
| [Add your own `${...}` variable](02-add-a-template-variable.md) | Every log line or file name should carry a deployment value, or a built-in variable must be replaced or removed |
