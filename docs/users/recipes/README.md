# users recipes

Task-first guides to `@spinajs/users`: creating and inviting accounts, suspending and deleting them, your own user data and columns, rules on account actions, account events and mails, and user data in authorization rules. For the HTTP routes over these actions see [`@spinajs/users-http`](../../users-http/README.md).

| Recipe | Use it when |
| --- | --- |
| [Create user accounts and invite people](01-create-and-invite-users.md) | Code, a script or an administrator creates accounts, with a password or by invite |
| [Suspend, ban and delete accounts](02-suspend-ban-and-delete-accounts.md) | An account must stop acting now: a timed ban, a switch-off or a closure |
| [Store your own data on a user](03-store-your-own-data-on-a-user.md) | You keep per-user facts (a plan, a CRM id) without a migration |
| [Add columns and query scopes to the user model](04-add-columns-to-the-user-model.md) | Every user has a value you filter or join on, or you need your own user scopes |
| [Add your own rules to account actions](05-add-rules-to-account-actions.md) | An action must be refused, narrowed or followed by your code, for every caller |
| [React to account changes in other services](06-react-to-account-changes.md) | A CRM, billing or security service must follow accounts through the queue |
| [Customize the account mails](07-customize-account-mails.md) | The lifecycle mails need your connection, templates or extra data, or must stay off |
| [Put user data on the principal for authorization rules](08-put-user-data-on-the-principal.md) | A policy or rule decides on something you store about the user |
