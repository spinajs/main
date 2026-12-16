---
"@spinajs/privacy": minor
---

`@spinajs/privacy/audit` adds the person's audit events to a subject export, as `extra.audit`: every trail but `privacy.audit.keep`, on every boot connection that holds a table trail. Other parties on the events are `'other'` unless a `SubjectPrincipalMatcher` recognises the person, and the client address is left out.
