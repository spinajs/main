---
"@spinajs/fs-onedrive": minor
---

`fsOneDrive` carries an options schema: an `fs.providers` entry with a missing or empty `tenantId`, `clientId` or `clientSecret`, or an upload size Graph does not accept, is refused with `InvalidConfiguration`, and `debug` and the upload sizes accept strings from environment variables. The defaults moved to the schema, so code that creates the provider itself calls `checkOptions(fsOneDrive, options)` first, and a subclass declares its own keys with `@OptionsSchema()`.
