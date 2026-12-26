---
'@spinajs/manifest': patch
'@spinajs/compiler': patch
---

A `config` condition in the manifest has no field `expected` any more. No build wrote it: `if (config.get('queue.default') === 'sqs')` was and is recorded as a
condition the build cannot decide. The branch of the doctor rule `CFG003` for it is deleted.
