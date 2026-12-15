# authn-oidc recipes

Task-first guides to signing in through external identity providers: adding Google and Microsoft sign-in, connecting a provider to an existing account, matching a first sign-in by verified email, and mapping claims and groups.

| Recipe | Use it when |
| --- | --- |
| [Add "Sign in with Google" and "Sign in with Microsoft"](01-sign-in-with-google-and-microsoft.md) | Users should sign in with Google, Entra ID, Keycloak, Auth0, Okta, GitHub or any OIDC provider |
| [Connect a sign-in provider to an account](02-connect-a-sign-in-provider-to-an-account.md) | Signed-in users add, list and remove the providers they sign in with |
| [Match a first sign-in to an existing account by verified email](03-match-a-first-sign-in-to-an-account.md) | Existing users move to single sign-on without linking by hand |
| [Map IdP claims and sync groups on every sign-in](04-map-claims-and-sync-groups.md) | Roles are managed at the provider, or a claim must decide who may sign in |
