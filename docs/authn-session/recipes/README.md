# authn-session recipes

Task-first guides to server-side sessions: where they are stored, how long they live, how to end them, and how to keep your own data on them.

| Recipe | Use it when |
| --- | --- |
| [Keep sessions in a shared store](01-keep-sessions-in-a-shared-store.md) | The app runs on several instances, must keep users signed in across restarts, or a production boot refuses `MemorySessionStore` |
| [Set idle and absolute session timeouts](02-set-session-timeouts.md) | Sessions must end after idle minutes, at a hard cap after login, or a background check must not count as activity |
| [Sign a user out on other devices or everywhere](03-sign-out-other-devices-or-everywhere.md) | A security event, a fraud check or the account page must end one, some or all of a user's sessions |
| [Keep your own data on the session](04-keep-your-own-data-on-the-session.md) | A per-login value, such as the chosen warehouse, must follow every request of that login |
