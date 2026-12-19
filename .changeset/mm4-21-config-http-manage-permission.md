---
"@spinajs/configuration-http": patch
---

From the 3.x merge-up (#903). Breaking: a `PATCH /configuration/:slug` body with `Default` or `Watch` needs `configuration:manage` on the entry and answers 403 without it; `admin.configuration` (and so `admin`) grants it, custom roles that change `Default` or `Watch` must add it.
