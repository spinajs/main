# authn-http recipes

Task-first guides to the HTTP side of authentication: signing in and out from a browser, guarding routes, asking again before sensitive actions, two-factor login, self-service registration and API tokens for scripts.

| Recipe | Use it when |
| --- | --- |
| [Sign users in and out from a browser app](01-sign-users-in-from-a-browser-app.md) | A web front end needs login, "who am I", the second-factor step and logout, with cookies and CSRF set up |
| [Protect routes and read the caller](02-protect-routes-and-read-the-caller.md) | Routes are for signed-in callers only, read who is calling, or keep values in the session |
| [Ask for the password or a second factor before a sensitive route](03-ask-again-before-a-sensitive-route.md) | A payout change or an export must not run on an old or single-factor session |
| [Turn on two-factor login with an authenticator app](04-turn-on-two-factor-login.md) | Users enrol TOTP from their account page, or some must enrol at their next login |
| [Let visitors register and verify their email address](05-let-visitors-register.md) | People sign themselves up and must prove their address before signing in |
| [Let scripts call your API with tokens next to browser sessions](06-give-scripts-api-tokens.md) | CI jobs and integrations need credentials, and you choose which routes take them |
