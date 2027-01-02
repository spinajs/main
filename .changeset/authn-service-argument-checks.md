---
'@spinajs/authn': major
'@spinajs/authn-local': patch
'@spinajs/authn-oidc': patch
'@spinajs/authn-session': patch
'@spinajs/authn-token': patch
---

`@spinajs/authn` no longer exports `isValidField`, `FieldValue`, `AUTHN_FIELD_SCHEMAS` and `reauthPasswordField`, and no longer depends on `ajv`. Check one value with `isNonEmptyString` of `@spinajs/util` and the `maxLength` of the field, and a whole body with `DataValidator`; use `passwordField` for `reauthPasswordField`, and `fieldSchema(id, field)` for a field with an id of its own. The services now count a value in UTF-16 code units, where they counted characters before: a login of more than 512 emoji passed this check and is refused now, and an OIDC group of more than 255 code units is left out of `groups`.
