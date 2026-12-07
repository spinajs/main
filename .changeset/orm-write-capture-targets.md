---
'@spinajs/orm': patch
---

`WriteCaptureMiddleware` is registered for insert, update, delete and truncate builders only, with and without a model, and `WriteCaptureConfinement` for updates and deletes only (`forQueries({ methods })`). A select, a schema builder or a raw query no longer builds or calls them; every write they captured, confined or refused before still gets them. A subclass or re-registration of either class without `when` is built for every query, as before; its hooks still skip the builders they do not handle.
