---
"@spinajs/telemetry": patch
---

From the 3.x merge-up (#911): Breaking: the scrape token's principal is not authenticated; it reads telemetry and no `IsAuthenticated` route of the app. The application's `@Access` routes without `@AllowAnonymous`, its own `@Access('telemetry:read')` included, now answer 401 to the token. An application that defines its own `authz.http.services` entry named `telemetry` must add `authenticated: false` to it to get this behaviour.
