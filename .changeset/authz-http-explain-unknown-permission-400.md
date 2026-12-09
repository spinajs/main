---
"@spinajs/authz-http": patch
---

`GET /authz/explain` answers 400 for a permission the domain does not register. `UnknownPermission` reached the error handler as a 500 for a client input; the controller now turns it into `InvalidArgument` naming `permission`, and the message does not repeat the value.
