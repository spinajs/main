---
"@spinajs/authn-session": minor
---

New service `StoredSessionReader`: a persistent session store injects it to turn a stored row into a session, so that every store treats a damaged row in the same way. A row with a field that cannot be read answers a session with its owner and an expiration that has passed: it signs nobody in, a revocation still finds it, and one warning names the owner and the fields. Only a row without a readable owner answers `null`. A stored `State` other than `active` or `pending`, or none, counts as a field that cannot be read.

During a rolling update a process that cannot read what a newer version stored ends that session, and the user signs in again.
