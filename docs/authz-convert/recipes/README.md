# authz-convert recipes

Task-first guides to `@spinajs/authz-convert`: converting a 2.x app's `rbac.*` config into 3.0 `authz.*`, `authn.*` and `users.*` files, checking the result from a script, and previewing how grants convert. The rest of the upgrade is in the [migration guide](../../authz/migration-guide.md).

| Recipe | Use it when |
| --- | --- |
| [Convert a 2.x app's `rbac` config to 3.0 config files](01-convert-an-app-config.md) | You reach the config step of the 2.x to 3.0 upgrade |
| [Check the conversion from a script](02-check-the-conversion-from-a-script.md) | CI must keep the converted files current and fail while keys are left to convert by hand |
| [Preview how 2.x grants become 3.0 roles](03-preview-grant-conversion.md) | You clean up the 2.x grants and want to see the 3.0 roles, relations and refusals after each change |
