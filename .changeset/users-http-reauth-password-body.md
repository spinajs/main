---
"@spinajs/users-http": patch
---

The API document shows the `reauthPassword` body field of `POST /users/security/deactivate/:user`, `DELETE /users/security/sessions/:user/:handle` and `DELETE /users/:user`, so a generated client can send it when the login is not recent. The routes take the same requests as before, also without a body; a `reauthPassword` that is an object or a list answers 400, as on `POST /users/security/ban/:user`. A client generated again from the OpenAPI document asks for the body: send `{}` when no password is needed.
