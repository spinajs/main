---
"@spinajs/authz-rbac": patch
---

The assignment of a share link keeps the link's expiry when `link.update` gives the link another role. `MemoryLinkStore` writes and moves that expiry too, as `DbLinkStore` does, and gets its assignment store from the container, so share links work with the in-memory stores of the recipe "Config-only roles, no database".

A link whose role was changed earlier keeps its assignment without an expiry until `link.update` names `expiresAt` again; the date it already has is enough. Access through the link ends with the link in any case.
