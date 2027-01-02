---
"@spinajs/tenancy-orm": minor
---

`@spinajs/tenancy-orm/custom-fields` keeps the custom fields of `@spinajs/custom-fields` per tenant: each tenant defines its own fields, and a rename or a removal changes the values of that tenant only. The migration `TenancyCustomFields_2027_01_01_00_00_00` adds the tenant column to `custom_field_definitions`. A model marked `@CustomFields()` whose metadata model is not a tenant model is refused.
