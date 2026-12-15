# authn-keys recipes

Task-first guides to public-key authentication: services that sign each request, users who sign in from a CLI with a device key, and tokens your API signs for other services.

| Recipe | Use it when |
| --- | --- |
| [Let a service call your API with its own key](01-let-a-service-call-your-api-with-its-key.md) | A bot, a CI runner or a partner backend calls your API without a password or a shared token |
| [Sign users in from a CLI with a key](02-sign-users-in-from-a-cli-with-a-key.md) | A command-line tool should get a session without asking for the password each run |
| [Sign tokens that other services verify](03-sign-tokens-other-services-verify.md) | Another service must trust short tickets your API issues, and follow key rotations |

For the login flow, second factors and login rules, see the [authn recipes](../../authn/recipes/README.md).
