---
"@spinajs/configuration-http": minor
---

From the 3.x merge-up (#907): Breaking: a refused `PATCH /configuration/:slug` answers a 400 problem document with `code` `configuration.invalid_value` or `configuration.invalid_body` and the message in `detail`, instead of `{ error: { message } }` for a refused value and the http validation problem for a body that breaks the schema, and the message names the broken constraint (`Value must be <= 100`) for the common ajv keywords whatever `validation.messages` says; `ConfigurationUpdateRefused` is new.
