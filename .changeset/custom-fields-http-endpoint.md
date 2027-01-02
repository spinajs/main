---
"@spinajs/custom-fields-http": minor
---

Routes for custom field definitions: `GET` and `POST /custom-fields/:entity`, `PATCH` and `DELETE /custom-fields/:entity/:key`. They need the permissions `custom-fields.definition:read` and `custom-fields.definition:write`, which the configuration of the package declares and which must be held globally. An answer has the label in the language of the request, and the list column and filter operators of the field. The package now depends on `@spinajs/authz-http`.
