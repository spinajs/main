---
"@spinajs/scheduler-http": patch
---

`GET /scheduler/schedules/:name/events` streams a `tenancy: 'each'` schedule on a controller marked `@AllTenants(reason)`; it answered 400 before.
