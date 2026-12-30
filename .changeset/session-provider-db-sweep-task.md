---
"@spinajs/session-provider-db": minor
---

The sweep of expired sessions can run once per cluster instead of once per instance. Import `@spinajs/session-provider-db/scheduler` (needs the optional peer `@spinajs/scheduler`) to declare the schedule `authn.session.db.sweep`: every 10 minutes on one replica, with the number of removed sessions as the result of the run. A `scheduler.schedules` entry with that name changes the timing.

`authn.session.db.cleanupInterval: 0` now turns the timer of `DbSessionStore` off. Before, the schema refused it. The default stays a sweep every 10 minutes in each instance.
