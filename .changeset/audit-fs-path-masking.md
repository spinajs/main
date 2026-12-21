---
"@spinajs/audit-fs": minor
---

A path that a trail hashes, masks or omits (`data.path` or `data.*`) no longer stays readable in the event's `subject.id`: a hashed path gives a subject with the same hash, a masked or omitted one gives no subject and `data.subjectOmitted: true`. New `fsAuditSubject(provider, path)` returns the subject to pass to `audit().trail(name).of()`. Stored events are not rewritten. `fsAuditEvent` takes the path form as a required argument.
