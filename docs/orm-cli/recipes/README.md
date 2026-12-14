# orm-cli recipes

Task-first guides to the `spinajs migrate-*` commands of `@spinajs/orm-cli`: running migrations in a deploy, recovering from a failed one, and generating migrations from models. Writing migrations is covered by the [orm recipes](../../orm/recipes/README.md), writing your own commands by the [cli recipes](../../cli/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Preview, apply and verify migrations in a deploy](01-migrate-in-a-deploy.md) | A release carries migrations that must be applied, once, before the new version starts |
| [Recover from a failed migration](02-recover-from-a-failed-migration.md) | A migration failed or was interrupted, the connection is blocked, or a release must be reverted |
| [Generate a migration from your model changes](03-generate-a-migration-from-models.md) | A model changed and you want the migration written for you, or CI should catch a missing one |
