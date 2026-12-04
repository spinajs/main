# authn recipes

Task-first guides to the `@spinajs/authn` core: signing users in from code, new login methods and second factors, the MFA policy, login rules, authentication events, sensitive actions and throttling.

| Recipe | Use it when |
| --- | --- |
| [Sign a user in from code](01-sign-in-from-code.md) | A CLI, a socket or a test must log a user in, with MFA, outside the HTTP routes |
| [Add a login method of your own](02-add-a-login-method.md) | Users sign in with a credential the shipped strategies do not take |
| [Decide who must pass a second factor](03-require-a-second-factor.md) | Enrolled users, admins or flagged accounts must pass a factor after the password |
| [Add a second factor of your own](04-add-a-second-factor.md) | You need a factor other than TOTP, such as an SMS code |
| [Add login rules with action hooks](05-add-login-rules.md) | A login must follow an app rule: a maintenance window, SSO for admins |
| [React to authentication events](06-react-to-authentication-events.md) | Logins and failures should send mail, reach a SIEM or be counted |
| [Protect a sensitive action](07-protect-a-sensitive-action.md) | An action needs a recent login and a second factor |
| [Slow down password guessing on several instances](08-slow-down-password-guessing.md) | The app runs on more than one instance, or the backoff needs tuning |
