---
"@spinajs/authz-rbac": patch
---

The assignment of a share link keeps the link's expiry when `link.update` gives the link another role. `MemoryLinkStore` writes and moves that expiry too, as `DbLinkStore` does, and gets its assignment store from the container, so share links work with the in-memory stores of the recipe "Config-only roles, no database".
