# configuration-http recipes

Task-first guides to the HTTP side of database-stored settings: editing exposed options with validation, limiting who reads and changes them, and replacing file settings through an upload route. For loading, exposing and watching options, see [`@spinajs/configuration-db-source`](../../configuration-db-source/README.md) and [`@spinajs/configuration`](../../configuration/README.md).

| Recipe | Use it when |
| --- | --- |
| [Let admins change settings at runtime over HTTP](01-let-admins-change-settings.md) | Operators must tune limits, flags or structured settings without a deploy, with server-side validation |
| [Control who reads and changes settings](02-control-access-to-settings.md) | Some roles may change settings, others only see them, and secret values must stay hidden |
| [Let admins upload a file as a setting](03-upload-a-file-setting.md) | A template or data file must be replaceable at runtime, checked on upload, with history and restore |
