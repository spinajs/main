# authz recipes

Task-first guides to the `@spinajs/authz` core: checking permissions, rows and fields, principals without a user, ceilings and delegation, debugging denials, your own models and resources, and changing access at run time.

| Recipe | Use it when |
| --- | --- |
| [Protect an operation with a permission](01-protect-an-operation.md) | A service method, job or route must refuse callers who may not perform it |
| [Decide on the row and filter its fields](02-decide-on-the-row.md) | Grants depend on the data, callers may see or edit only some fields, or a table needs per-row answers |
| [Run code without a signed-in user](03-run-code-without-a-user.md) | Cron jobs, scripts and webhooks must act as `SYSTEM` or for a specific user |
| [Limit a token or an agent to part of a user's rights](04-limit-a-token-or-an-agent.md) | An API key, integration or AI agent acts for a user with less than the user's access |
| [Find out why a check denied](05-find-out-why-a-check-denied.md) | A 403 needs an explanation, or denials must reach monitoring |
| [Add a rule of your own with a model](06-write-your-own-model.md) | A rule fits neither roles nor policies, such as a maintenance freeze |
| [Authorize objects that live outside your database](07-authorize-resources-outside-the-orm.md) | Resources come from an external API and roles on their containers must apply |
| [Grant and revoke access at runtime](08-change-access-at-runtime.md) | App flows or admin screens change who holds which role, and other systems must hear about it |
