# configuration-fs-protocol recipes

Task-first guides to `fs-path://` config values: folder paths tied to `@spinajs/fs` providers, and protocols built on top of them. For config files, sources and injection in general, see the [`@spinajs/configuration`](../../configuration/README.md) docs; for providers, see [`@spinajs/fs`](../../fs/README.md).

| Recipe | Use it when |
| --- | --- |
| [Keep folder paths in config relative to a file provider](01-folder-paths-from-providers.md) | Code needs absolute folder paths, and the root differs per environment |
| [Create the configured folder on first read](02-create-folder-on-first-read.md) | Configured folders must exist before code writes into them, or a misspelled provider name should be reported at boot |
