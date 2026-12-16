---
"@spinajs/manifest": minor
---

`dataMap(manifest)` builds the personal-data map of an application from the manifest's `personalData` section: its data subjects, and each personal model with its table, connection, access resource, tenant flag, erasure mode, retention, purpose and personal columns (category, retention, purpose), sorted by model id, with the manifest hash. `dataMapMarkdown(map)` renders it as Markdown.
