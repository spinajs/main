# authn-orm recipes

Task-first guides to `@spinajs/authn-orm`: putting the authentication stores on your database, and using its single-use secrets and nonces for actions of your own. Throttle tuning is in the [authn recipes](../../authn/recipes/08-slow-down-password-guessing.md).

| Recipe | Use it when |
| --- | --- |
| [Keep authentication state in your SQL database](01-store-authentication-data-in-your-database.md) | Throttles, secrets, links, nonces and MFA enrolments must be shared by every instance and survive restarts |
| [Confirm an action with a single-use link](02-confirm-an-action-with-a-single-use-link.md) | An action or an invitation needs a mailed link that expires and works once |
| [Reject a replayed webhook delivery](03-reject-a-replayed-webhook.md) | A signed delivery or another expiring value must be accepted only once across instances |
