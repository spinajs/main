---
"@spinajs/configuration-db-source": minor
---

From the 3.x merge-up: `Default` and `Watch` changed in the database survive a restart (#906); a stored value the schema refuses is skipped and named (#909); the queries share one wait for authz (#914); the watch poll follows the `Watch` column (#918); exposed options are swept after a migration run (#923); `configuration.db.changed` is emitted after a watched value changed (#929); the watch timer ends through dispose (#959).
