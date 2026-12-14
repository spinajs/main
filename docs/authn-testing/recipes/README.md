# authn-testing recipes

Task-first guides to `@spinajs/authn-testing`: signed-in users for unit tests, the failure paths of login code, and contract checks for a login method of your own.

| Recipe | Use it when |
| --- | --- |
| [Sign a test user in without a database](01-sign-in-a-test-user.md) | Code under test takes a `Principal` and decides on who signed in and how (MFA, token) |
| [Test the failure paths of your login code](02-test-login-failure-paths.md) | Your login code must answer wrong, unknown and banned accounts alike, and pass a throttle's wait on |
| [Check a login method of your own against the contract](03-check-a-login-method-against-the-contract.md) | You wrote an `AuthenticationStrategy` (or a store) and want its security rules checked in CI |

For test apps, configuration and response contracts see the [testing recipes](../../testing/recipes/README.md); for the login flow itself see the [authn recipes](../../authn/recipes/README.md).
