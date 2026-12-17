---
"@spinajs/configuration-http": minor
---

From the 3.x merge-up (#907). Breaking: a refused `PATCH /configuration/:slug` answers a 400 problem document with `code` `configuration.invalid_body` or `configuration.invalid_value` and the message in `detail`, instead of `{ error: { message } }`, and the message names the broken constraint (`Value must be <= 100`) whatever `validation.messages` says; `ConfigurationUpdateRefused` is new.
