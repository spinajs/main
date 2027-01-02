---
"@spinajs/custom-fields": minor
"@spinajs/custom-fields-http": minor
"@spinajs/tenancy-orm": minor
---

With `@spinajs/tenancy-orm/custom-fields` the routes under `/custom-fields` check their permissions at the tenant of the request, so a role that is held at one tenant can read and change the definitions of that tenant. Without the entry they are checked at `$global`. `CustomFieldModels.definitionsScope()` answers the scope that the definitions belong to.
