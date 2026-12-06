# Accept schemas defined at runtime

Let admins or tenants define their own forms: check each submitted schema with `validateSchema()`, store it under a per-tenant `$id` with `addSchema()`, and validate answers against that id. A broken schema is refused where it is written, not on every later submission.

## When to use

- Admins build forms, surveys or product attributes in a UI, and the answers must be validated.
- A plugin installs its schemas after the application has started.
- Schemas live in a database row and change without a deploy.

## What you need

- Packages: `@spinajs/validation`, `@spinajs/di`
- A place to persist the schemas (a table, a file); this recipe keeps them in memory.

## Steps

1. Put the tenant in the schema id, for example `http://forms/tenants/42/order.schema.json`: the registry is process-wide.
2. Call `validateSchema(schema)` before storing. It checks the schema against the JSON Schema meta-schema and compiles it, so it also catches unknown formats and keywords and unresolvable `$ref`s. It never registers anything and never throws.
3. To replace a schema, call `removeSchema(id)` first: `addSchema()` keeps the first schema registered under an id.
4. Validate answers with `validate(id, answers)` or `tryValidate(id, answers)`.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { DataValidator, IValidationError } from '@spinajs/validation';

export interface FormDefinition {
  tenantId: number;
  formKey: string;
  schema: Record<string, unknown>;
}

@Injectable()
export class TenantForms {
  @Autoinject()
  protected Validator!: DataValidator;

  public idOf(tenantId: number, formKey: string) {
    return `http://forms/tenants/${tenantId}/${encodeURIComponent(formKey)}.schema.json`;
  }

  /** Installs or replaces a form. Returns the problems when the schema is refused. */
  public define(form: FormDefinition): IValidationError[] {
    // the id comes from the tenant, never from the submitted schema
    const { $id: _ignored, ...schema } = form.schema;

    const [isValid, errors] = this.Validator.validateSchema(schema);
    if (!isValid) {
      return errors ?? [];
    }

    const id = this.idOf(form.tenantId, form.formKey);
    this.Validator.removeSchema(id);
    this.Validator.addSchema(schema, id);
    return [];
  }

  public isDefined(tenantId: number, formKey: string) {
    return this.Validator.hasSchema(this.idOf(tenantId, formKey));
  }

  /** Throws ValidationFailed (400 in @spinajs/http) for bad answers. */
  public submit(tenantId: number, formKey: string, answers: Record<string, unknown>) {
    this.Validator.validate(this.idOf(tenantId, formKey), structuredClone(answers));
  }

  public demo() {
    // [{ keyword: 'invalid_schema', message: 'unknown format "postcode" ignored in schema at path "#/properties/zip"', ... }]
    const refused = this.define({ tenantId: 42, formKey: 'delivery', schema: { type: 'object', properties: { zip: { type: 'string', format: 'postcode' } } } });

    // [{ instancePath: '/type', keyword: 'enum', params: { allowedValues: ['array', 'boolean', ...] } }, ...]
    const misspelled = this.define({ tenantId: 42, formKey: 'delivery', schema: { type: 'objekt' } });

    // []
    const accepted = this.define({
      tenantId: 42,
      formKey: 'delivery',
      schema: { type: 'object', properties: { size: { enum: ['S', 'M', 'L'] } }, required: ['size'] },
    });

    return { refused, misspelled, accepted };
  }
}
```

## How it works

- `validateSchema()` runs two checks: Ajv's meta-schema check, then a compile of a copy without `$id`. The meta-schema accepts any string as a `format`; only the compile finds that no such format is registered. Compile errors come back as one `invalid_schema` error carrying Ajv's message.
- `addSchema(schema, id)` registers the schema under `id`, on the main Ajv instance and on the strict one. It compiles nothing; that happens on the first `hasSchema()`, `getSchema()` or validation.
- `validate(id, data)` with an unknown id throws `InvalidArgument('objects schema is not set')`, never passes silently.

See [Runtime schemas](../04-runtime-schemas.md) for each method.

## Variations

- **Load stored schemas at boot.** A `SchemaSource` whose `Load()` reads the table returns them as `{ schema, file }` entries with `$id` set; they are registered before the first request. See [Share schemas](03-share-schemas.md) and [Schema sources](../05-schema-sources.md#schemasource-custom-implementation).
- **Let tenant forms reuse shared parts.** A stored schema may `$ref` a schema shipped with the app (`{ $ref: 'http://app/address.schema.json' }`); `validateSchema()` refuses it when the reference does not resolve.
- **Observe or veto registrations.** Override `addSchema()` in a [`DataValidator` subclass](../08-customizing-the-validator.md).

## Pitfalls

- **`addSchema()` does not replace.** A second call with the same id logs a warning and keeps the old schema. Remove first.
- **The registry is shared by all tenants.** An id without the tenant lets one tenant overwrite another's form.
- **Skipping `validateSchema()`** moves the failure to every submission: `hasSchema()` and validation throw on a schema that cannot compile.
- **Ids must be URIs Ajv can serialize.** `http://forms/...` works; a bare `urn:x` throws from `addSchema()`.
- **Every process holds its own registry.** With several instances, load stored schemas at boot (a `SchemaSource`) and broadcast changes, or each instance only knows what it registered itself.

## See also

- [Runtime schemas](../04-runtime-schemas.md)
- [Schema sources](../05-schema-sources.md)
- [Validation errors](../07-validation-errors.md)
- [Share schemas with `$id`, `$ref` and `$merge`](03-share-schemas.md)
