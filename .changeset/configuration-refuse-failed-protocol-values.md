---
"@spinajs/configuration": major
---

A configuration value that cannot be loaded is refused. When a registered protocol (`aws-secrets://`, `aws-parameters://` or your own `ConfigVarProtocol`) rejects a look-up, `load()` throws one `InvalidConfiguration` that names every such key and its protocol: the boot stops, and a reload keeps the values it had. The reason is in the log. This includes an environment variable that holds such a reference.

Breaking: an application that starts without access to its secret store has to say which values it can do without. Add `?optional=true` (the value is then `''`) or `?default=<value>` to the AWS references, or return a fallback from `getVar()` of your own protocol. Commands and CI jobs that load the configuration need the same. `fs-path://` values are not affected.
