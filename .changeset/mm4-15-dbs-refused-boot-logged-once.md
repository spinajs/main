---
"@spinajs/configuration-db-source": patch
---

From the 3.x merge-up (#926). A refused authz boot is logged once per cause and retried on the next poll.

When the `AuthzService` the configuration source boots itself is refused (for example the authz tables do not exist yet), the refusal is logged once as `AuthzService of domain root refused to boot for the configuration source`, the sweep, sync and poll skip their own error line for it, and the next poll tries the boot again. The self-boot warning is logged once.
