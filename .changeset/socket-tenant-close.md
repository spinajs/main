---
"@spinajs/tenancy-http": minor
---

A live socket of a tenant that is no longer active (suspended, deleting, deleted) is ended with the reason `tenant unavailable`, with or without a session and whatever `http.socket.auth.revalidateMs` says: within 5 seconds of the tenant's change on the `TenantChangeBus`, and by a sweep every 5 seconds for a change the process did not hear.
