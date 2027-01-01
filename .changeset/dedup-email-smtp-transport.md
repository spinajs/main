---
"@spinajs/email-smtp-transport": patch
---

Uses `safeDecodeURIComponent` from `@spinajs/util` instead of a local copy and one local OAuth2 type check instead of four; no behaviour change.
