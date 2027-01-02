---
"@spinajs/configuration": patch
---

A configuration key that a release removed fails the boot with the text that says what to set instead, such as `authn.session.aws.configPath Removed in 4.0: put the content of the file into config.`, and no longer with `must NOT be valid`. It applies to every key a schema refuses with `{ not: {}, description }`.
