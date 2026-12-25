---
"@spinajs/validation": patch
---

The package no longer lists `lodash`, `ajv-keywords` and `ajv-merge-patch`, which it does not import. The keywords stay available: `@spinajs/configuration` installs both plugins.
