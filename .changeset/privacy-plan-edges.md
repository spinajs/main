---
"@spinajs/privacy": minor
---

The cascade plan follows keys one hop out to personal models (`outward`), nullifies nullable keys into rows a `delete` step removes (`nullify`), and blocks a delete that a NOT NULL key, a key of unknown nullability or a cycle makes unsafe (`blocked`).
