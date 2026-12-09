---
"@spinajs/authz-cache": minor
"@spinajs/authz": minor
---

New package `@spinajs/authz-cache`: `TagBusChangeBus`, an authz `ChangeBus` on the tag bus of `@spinajs/cache`. A role, grant or policy change published on one process drops the cached decisions of every process the tag bus reaches; with `@spinajs/cache-orm` that is the tag log in the application's database, with no message broker. Select it with `authz.bus.service: 'TagBusChangeBus'`. A change also bumps its decision tags under `authz:<domain>:` in the cache stores. A process that starts listening late, or after its cache could not start, drops its cached decisions once, as a `local` change that is not sent to other processes. `@spinajs/authz` exports `invalidationTags`, the mapping from change tags to decision-cache tags it already used.
