# validation recipes

Task-first guides to `@spinajs/validation`: validating DTOs in services and controllers, shared and runtime schemas, cross-field rules, custom formats, error reporting and Standard Schema libraries such as zod.

| Recipe | Use it when |
| --- | --- |
| [Validate input in a service](01-validate-input-in-a-service.md) | A service, job or import must check data against a schema before it acts on it |
| [Validate request bodies and query strings](02-validate-request-input.md) | A controller should answer bad input with 400 before the action runs |
| [Share schemas with `$id`, `$ref` and `$merge`](03-share-schemas.md) | Several DTOs or services use the same address, money or customer shape |
| [Compare fields and use the extra keywords](04-cross-field-rules.md) | A rule spans two fields, or needs trimming, unique items or ranges |
| [Add a custom format or keyword](05-custom-format-and-keyword.md) | Your domain has a value type JSON Schema does not know (SKU, tax id) |
| [Accept schemas defined at runtime](06-runtime-schemas.md) | Admins or tenants define forms whose schemas live in a database |
| [Report errors from schemas and business rules](07-report-errors.md) | A UI needs messages per field, or a check needs a database and must answer like a schema failure |
| [Validate with zod or another Standard Schema library](08-standard-schema-zod.md) | The team already writes zod (or valibot, ArkType) schemas, or needs async refinements |
