---
area: http
paths:
  - 'packages/http/src/schemas/RouteArgsSchemas.ts'
  - 'packages/*/src/config/validation*'
imports:
  - '@spinajs/validation'
  - '@spinajs/http'
  - '@spinajs/di'
  - 'ajv'
  - 'ajv-formats'
  - 'ajv-keywords'
symbols:
  - 'Ajv'
  - 'DataValidator'
  - 'Schema'
  - 'ValidationFailed'
  - 'manifestValidatorOf'
  - 'sanitizeError'
  - 'JSON.parse'
  - '@Body'
  - '@BodyField'
  - '@Query'
  - '@QueryField'
  - '@Param'
  - '@Header'
  - '@HeadersField'
---

# HTTP reviewer: validation

How a schema is written, how data is checked against it, and what the errors hold: for route arguments, and for data that a service,
a job or a transport checks itself. Schemas with an id, schema sources and providers, own formats and keywords, and changes inside
`packages/validation` are in `validation-sources.md`. Which decorator takes a value, what an absent value is, and the schema of a
single argument are in `arguments.md`. The answer that a failed check becomes is in `errors.md`. Files and form fields are in
`uploads.md`. Configuration files have a validator of their own (area `configuration`).

## Read first

- `../_common.md`
- `docs/validation/README.md`, then by feature: checking data `01`, options `02`, `@Schema` and zod `03`, a schema built per call
  `04`, errors `07`, an Ajv instance of your own `08`, JSDoc tags `09`, the build manifest `10`
- `docs/http/04-route-arguments.md`, "Validation and conversion" and "Validation from the manifest"

## Writing a schema

### HTTP-SCHEMA-01 (block): data from outside has a schema that runs where the code runs

**Why:** TypeScript types are gone at run time. With a schema that does not run, the code works with whatever was sent.
**Choices:** the ways to declare one argument of a route are in HTTP-ARG-01 of `arguments.md`. For the schema itself:

| Option | Fits | Does not fit |
| --- | --- | --- |
| class with an object `@Schema({...})` | several fields; runs in every application | |
| class with `@Schema('<$id>')` | a schema that files or other code use too | an id that no source registers, see HTTP-SOURCE-01 in `validation-sources.md` |
| class with a Standard Schema, such as zod | a rule that needs code or an `await` | the code needs its output, see HTTP-SCHEMA-08 |
| class or interface with JSDoc tags | route arguments of an application with a manifest (`system.manifest.mode` `prefer` or `require`) | a shipped package, a service, a job: nothing is checked there |
| a schema constant and `DataValidator` | data that no route brings: a webhook, an import row, a message, a CLI argument | route arguments: they are checked already |

**Find:** for each parse of outside data (`JSON.parse`, a message, a row of a file, a reply of another system) and each new DTO name
the option, and whether the code runs in a package or in an application with a manifest.
**Break:**
- the type is cast (`JSON.parse(text) as Order`) and its fields are used;
- the option does not fit, by the table.
**Not a break:** another option than the one you would take. Data that the same application wrote for itself.
**Source:** `using-http` skill, the table of needs; `docs/validation/09-dto-constraints-jsdoc.md`, "When the schema applies";
`docs/validation/recipes/01-validate-input-in-a-service.md`, "When to use".

    // bad: a type is no check
    const order = JSON.parse(message.Body) as Order;
    await this.Orders.place(order);

    // good
    const order: unknown = JSON.parse(message.Body);
    const [isValid, errors] = this.Validator.tryValidate(Order, order as object);
    if (!isValid) return this.reject(message, errors);

### HTTP-SCHEMA-02 (block): a field that the schema does not name cannot reach a write

**Why:** `removeAdditional` is off and an object schema is open by default. `{ "name": "a", "role": "admin" }` passes, and a write
of the whole object stores the role.
**Find:** take each explicit object schema, nested ones too, without `additionalProperties: false`. Follow the checked object: is it
spread, given to `Object.assign`, `insert`, `update`, a model, a message or another service as a whole?
**Break:** the object is open and is passed on as a whole, such as `Object.assign(user, body)`.
**Not a break:** the code picks the fields by name. An open schema for the event of a foreign system, which may add a field any day,
when the code picks what it stores. A schema derived by the manifest: nested objects are closed, and undeclared root
keys of a whole body are dropped. Where a closed schema is wrong is HTTP-ARG-09 in `arguments.md`.
**Source:** `docs/validation/recipes/02-validate-request-input.md`, "Pitfalls"; `docs/validation/02-validator-options.md`, "Patterns
and antipatterns".

### HTTP-SCHEMA-03 (block): the fields of a schema have the limits that their use needs

**Why:** a field in an object schema has no limit by default. One request then loads the whole table or hashes a text of 5 MB. The
same rule for a schema of one argument is HTTP-ARG-03.
**Find:** follow each string, number and list of the schema to the work it causes: a query, a loop, a page size, a hash, a pattern,
a column with a length.
**Break:**
- a string that goes into a column with a length, a search, a hash or a pattern of your own has no `maxLength`, `enum`, `const`,
  `format` or bounded `pattern`;
- a number used as a page size, count or repeat has no `maximum`;
- an array with a query or call per item has no `maxItems`.
**Not a break:** the code that uses the value bounds it, such as a service that cuts the page size. A text without a use from the
list: the size limit of the body bounds it.
**Source:** `docs/validation/recipes/02-validate-request-input.md`, "Steps"; `docs/http/04-route-arguments.md`, "Body size limits".

### HTTP-SCHEMA-04 (block): a class and its schema name the same fields with the same types

**Why:** the code trusts the class and the check follows the schema. Where they differ, a field is `undefined` or has another type
than the code says. The constructor of a class for an argument is HTTP-ARG-05.
**Find:** put the class next to its schema. Compare names, types and which fields are optional.
**Break:**
- a field is not optional in the class and not in `required`, and the code uses it without a check;
- a field that the code reads is missing in `properties`, or has another name or type there;
- only the class changed in the pull request, or only the schema.
**Source:** `docs/validation/03-schema-decorator.md`, "Best practices"; `docs/validation/recipes/02-validate-request-input.md`,
"Steps".

### HTTP-SCHEMA-05 (block): credentials and permission input are checked without type conversion

**Why:** by default `{ "login": 123 }` passes `type: 'string'` as `"123"`, and `"true"` passes `type: 'boolean'`. The stored or
compared value is not the one the client sent.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| a schema with an `$id` that starts with a prefix of `validation.strict.idPrefixes` (`authn.` and `authz.` are shipped) | a login, password, token, code, role, permission or subject in a route argument or a service | |
| `tryValidate(schema, data, { coerceTypes: false })` | one call in your own code that must store the value as sent | a route argument: the option cannot be passed there |
| the schema of the manifest | a JSON body: it is never converted | query, path, header and cookie: they are converted |
| the default, with conversion | query strings and form fields, where every value is text | the input named in the title |

**Find:** for each schema of such input read its `$id`. For a prefix that is not shipped, look for it in the configuration of the
package. When another schema points to it with `$ref`, read the `$id` of the outer one.
**Break:**
- an explicit schema of such input has no `$id`, or one without a strict prefix;
- the strict schema is only reached by `$ref` from a schema that is not strict: the outer `$id` decides;
- a new prefix is used and no configuration adds it to `idPrefixes`.
**Not a break:** a Standard Schema, such as zod, without an `$id`: its data is never converted. A code whose pattern accepts only
one spelling of the value, such as `^[0-9]{8}$` for a voucher: the number and the text are the same code.
**Source:** `docs/validation/02-validator-options.md`, "Strict schema ids"; `packages/validation/CLAUDE.md`, "Invariants".

### HTTP-SCHEMA-06 (block): a rule between two fields points to the right field, and that field is required

**Why:** a `$data` rule whose field is missing is skipped. A password without its confirmation then passes.
**Choices:**

| Option | Fits |
| --- | --- |
| `{ $data: '1/other' }` as the value of `const`, `minimum`, `maximum`, `formatMinimum` and others | equal, greater or later than another field of the same data |
| a keyword of `ajv-keywords`, such as `uniqueItemProperties`, `range`, `transform` | no repeated key in a list, a range, trimmed or lower-case text |
| a check in the service that throws `ValidationFailed` | a rule that needs the database or another service, see HTTP-VALIDATOR-05 |

**Find:** resolve each pointer by hand. It starts at the field that holds the rule: `1/password` in `/confirm` is the neighbour
`/password`. Then read `required`.
**Break:**
- the pointer starts with `0/` for a neighbour, or names a field that does not exist;
- the field that it points to, or the one that holds the rule, can be missing and the code relies on the rule;
- `formatMinimum` or `formatMaximum` has no `format` next to it, or own code compares what the first two options can compare.
**Source:** `docs/validation/recipes/04-cross-field-rules.md`, "Steps" and "Pitfalls".

### HTTP-SCHEMA-07 (block): a limit in a JSDoc tag has an effect

**Why:** a wrong tag gives no error. The limit that the author sees in the code does not exist.
**Find:** for each tag on a DTO property check the text after it, whether the class has a `@Schema`, and what reads the field.
**Break:**
- the class also has `@Schema`: the explicit schema wins and the tags are ignored;
- a number tag holds text that is no number (`@maxLength 64 chars`): it is skipped;
- `@format` names a format that is not in `ajv-formats` and is not `decimal`, or one added to `DataValidator` only: it accepts
  everything;
- the code expects `@default` to fill a missing value: a derived schema fills nothing;
- the type has a hydrator, or the argument is a file, a form, a model or a custom one: the derived schema is not used for it.
**Source:** `docs/validation/09-dto-constraints-jsdoc.md`, "Tags", "When the schema applies" and "Formats and strictness";
`docs/http/04-route-arguments.md`, "Validation from the manifest".

### HTTP-SCHEMA-08 (block): a Standard Schema is used as a check, not as a converter

**Why:** only the verdict of zod, valibot or ArkType is used. Their defaults, transforms and stripped keys are not applied, so the
code gets the raw input.
**Find:** look for `default`, `transform`, `coerce`, `trim` and stripped keys in the schema, then at how the data is used. Look for
`refine(async ...)`, and at the method that checks it.
**Break:**
- the code relies on a converted, filled or removed value;
- an async rule is checked with `validate()` or `tryValidate()`: both throw `InvalidOperation`. Use `validateAsync()`;
- a zod 4 class is part of a public API, and its module exports no `const <ClassName>JsonSchema`: the manifest and the API
  document then show a partial schema (diagnostic `SCH004`). A call in place of a literal, such as `z.toJSONSchema(...)`, is not
  read either (`SCH006`);
- the same export is added for zod 3, valibot or ArkType, as if it helped: it is read for zod 4 only.
**Not a break:** async rules in a route argument: routes use `validateAsync()`. A partial schema of zod 3, valibot or ArkType:
there is no way to give a better one.
**Source:** `docs/validation/03-schema-decorator.md`, "Standard Schema" and "zod 4 with a JSON Schema for the manifest";
`docs/validation/recipes/08-standard-schema-zod.md`, "Pitfalls".

### HTTP-SCHEMA-09 (fix): a shared shape is written once, and a DTO name is used once

**Why:** copies drift apart. The API document and `SchemaProvider` find a DTO by its class name: of two with one name, the one
imported last describes both.
**Find:** compare new schemas with others of the package. Search `packages/*/src` for a class with the same name and `@Schema`.
**Break:**
- the same object is copied into a second schema: register it and use `{ $ref: '<$id>' }`;
- an update schema repeats the create schema: use `$merge` with `{ source: { $ref }, with: { required: [] } }`, or share the
  `properties` constant;
- two `@Schema` classes have the same name;
- code writes into a schema object after `@Schema` got it: the same object is used for checking.
**Source:** `docs/validation/recipes/03-share-schemas.md`, "Steps"; `docs/validation/03-schema-decorator.md`, "Important behaviour".

## Checking data in your own code

### HTTP-VALIDATOR-01 (block): data is checked by the one `DataValidator`

**Why:** a second Ajv instance misses the registered schemas, the strict ids and the protection against infinite numbers and hostile
objects, and its errors carry request values to the client.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `@Autoinject()` a `DataValidator` | services, jobs, imports, webhooks | |
| subclass of `DataValidator` | formats or keywords of your own for the whole application, see HTTP-KEYWORD-01 in `validation-sources.md` | a shipped package: only one subclass can win |
| `manifestValidatorOf(manifest)` | another transport that checks the types of the application | a service |
| own Ajv with `addSpinajsFormats`, `addSafeKeywords`, `dropNonFiniteDuplicates`, `nonFiniteErrors` and `sanitizeError` | a package that must compile under other options, as `http-socket` does for contracts | the options are the usual ones |
| `registerConfigurationSchemaAtImport()` of `@spinajs/configuration` | configuration keys of a package | any other data |

**Find:** look for `new Ajv`, `.compile(`, `new DataValidator()` and hand-written `typeof` checks of several fields.
**Break:**
- `new Ajv(...)` without a reason from the table, or without one of the helpers named there and `verbose: true`;
- `new DataValidator()`: nothing is injected and the replacement of the application is missed;
- a hand-written check of an object that a schema can express;
- `ManifestValidator`: `{ coerce: true }` for JSON, a new one per call, or a missing manifest or thrown error taken as "valid".
**Not a break:** a package that may not import `@spinajs/validation` (`scripts/package-layers.cjs`). A check of one value.
**Source:** `docs/validation/08-customizing-the-validator.md`, "Your own Ajv instance";
`docs/validation/10-manifest-validation.md`, "`ManifestValidationOptions`" and "Schemas it refuses".

### HTTP-VALIDATOR-02 (block): the method fits the call, and its result is used

**Why:** `validate()` answers 400. For data that the caller did not send, such as the reply of a payment provider, that blames the
client for a fault of the server. An ignored `tryValidate()` checks nothing.
**Choices:**

| Method | Fits | Does not fit |
| --- | --- | --- |
| `validate(schema, data)` or `validate(instance)` | input of the caller; bad data must stop the call | the schema is a Standard Schema with an async rule |
| `validateAsync(...)` | the same, with an async rule | |
| `tryValidate(...)` | a failure is an expected branch: an import row, a webhook, a message; data that the caller did not send | |
| `tryValidateRuntimeSchema(schema, data)` | a schema that the code builds per call, see HTTP-VALIDATOR-04 | data that needs conversion |

**Find:** for each call ask who made the data. Count the arguments. Follow the result.
**Break:**
- `validate()` in a request on a stored row, a configuration value or a reply of another system, and nothing catches it;
- the `[isValid, errors]` of `tryValidate()` is dropped, or only logged, and the data is used;
- one argument that is a class (`validate(Dto)`) or a plain object without `@Schema`: this always fails;
- `validateAsync()` without `await`.
**Source:** `docs/validation/01-validating-data.md`, "API", "Best practices" and "Patterns and antipatterns".

    // bad: a broken provider reply becomes "400, your input is wrong"
    this.Validator.validate(PROVIDER_REPLY, reply);

    // good
    const [isValid] = this.Validator.tryValidate(PROVIDER_REPLY, reply);
    if (!isValid) throw new UnexpectedServerError('the payment provider sent an unknown reply');

### HTTP-VALIDATOR-03 (block): the code uses the object that was checked, and keeps the original where it needs it

**Why:** a check writes into the data: it converts types, fills defaults and can trim text. After `validate(schema, copy)` the
original still holds `page: '3'`. After `validate(schema, original)` a signature over the original no longer fits.
**Find:** follow both the object that was checked and the one it came from, until the end of the method.
**Break:**
- a copy is checked, and then the original is used as if it were converted or had its defaults;
- an object is checked in place, and later compared, signed, hashed, stored as received or given back to the caller as sent;
- a shared constant or a cached object is checked in place.
**Not a break:** the schema is strict and has no `default` and no `transform`: nothing is written.
**Source:** `docs/validation/01-validating-data.md`, "Important behaviour" and "Patterns and antipatterns".

### HTTP-VALIDATOR-04 (block): a schema object is built once

**Why:** Ajv keeps the code of every schema object it compiled until the process ends. A schema built per call is compiled each
time, which blocks the process (about 10 ms for 20 fields), and its memory never comes back.
**Find:** look where the object given to `validate()` or `tryValidate()` is created: module constant, `@Schema`, or in the method.
**Break:**
- an object literal, a spread or a function result inside a method that runs often;
- a schema built from rows or configuration goes to `tryValidate()`. Use `tryValidateRuntimeSchema()`: it knows an equal schema by
  its text and frees old ones.
**Not a break:** code that runs once, such as a migration, a command or startup.
**Source:** `docs/validation/04-runtime-schemas.md`, "Best practices" and
"`tryValidateRuntimeSchema(schema, data)`: validate without registering".

### HTTP-VALIDATOR-05 (block): an error that you build names the rule and the place, never the value

**Why:** the errors go into the 400 answer and into logs. A hand-built error is cleaned only for rules with `$data`, so a password
or token in `params` or `message` reaches both.
**Choices:**

| Option | Fits |
| --- | --- |
| `throw new ValidationFailed(message, errors)` | the input is wrong by a rule that a schema cannot express, or several rows or fields fail at once |
| a subclass of `ValidationFailed` | the same, and a caller must tell it apart. It answers 400 too |
| `InvalidArgument(message, fieldName, errorCode)` | one argument of a service method is wrong |
| `ResourceDuplicated`, `ResourceNotFound`, `Forbidden` | the input is fine, and the state refuses it, see HTTP-ERROR-01 |

**Find:** for each `new ValidationFailed` read every `params`, `message` and `instancePath`. For errors of an own Ajv instance
follow them to the answer, the log line or the exception.
**Break:**
- `params` or `message` holds the value, or a library message that quotes it;
- raw Ajv errors leave the code without `sanitizeError()`: they can hold `data` and `parentSchema`;
- `new ValidationFailed(message, errors)` with errors of an own Ajv instance that is not `verbose`, for a schema with `$data`
  rules. Give the schema as the third argument, or the value of the other field stays in the error;
- errors of one row keep the path inside the row. Set `instancePath` to `/rows/3/email`, so that the client finds the field.
**Source:** `docs/validation/07-validation-errors.md`, "`ValidationFailed`: thrown from your own checks", "Important behaviour",
"Best practices" and "Patterns and antipatterns".

    // bad
    const error = { instancePath: '/token', schemaPath: '', keyword: 'format', params: { value: body.token } };
    // good
    const error = { instancePath: '/token', schemaPath: '', keyword: 'format', params: { format: 'jwt' } };
    throw new ValidationFailed('bad token', [error]);

### HTTP-VALIDATOR-06 (fix): code that reads the errors finds a missing field too

**Why:** the error of a missing field is on its parent. A form that asks for `/email` shows no message when the email is missing.
**Find:** look for `details`, `parameter`, `getFieldErrors()` and `getFieldRequirements()`.
**Break:**
- a missing field is looked up by its own path, instead of by `params.missingProperty` of rule `required`;
- code branches on the text of `message`: it depends on `validation.messages`. Use `rule` and `params`;
- code reads `message` of `parameter` without a fallback: by default it is absent there. `details` always has one;
- `getFieldRequirements()` is used for a field behind `$ref`, `items`, `allOf` or `oneOf`, or for a class with
  `@Schema('<$id>')`: it gives `null`.
**Source:** `docs/validation/07-validation-errors.md`, "`ValidationFailed`", "Important behaviour", "Messages" and "Best
practices".

### HTTP-VALIDATOR-07 (block): a package does not change the validation of the whole application

**Why:** the `validation` key holds the options of the one `DataValidator`. A package that sets them in its own configuration
changes every route of every application that installs it.
**Find:** look for a `validation` key in configuration files of the package and in code that sets configuration.
**Break:**
- `removeAdditional: 'all'`: unknown fields are silently dropped everywhere. Close the schema instead;
- `strict: false` or `strict: { ajvStrict: false }`: an unknown format then accepts every value;
- `coerceTypes` or `useDefaults` set for the needs of one schema;
- a list in `strict.idPrefixes` that hopes to replace the shipped one: it is added to it.
**Not a break:** the package adds a prefix of its own to `strict.idPrefixes`. The application sets its own options.
**Source:** `docs/validation/02-validator-options.md`, "Configuration", "Important behaviour" and "Patterns and antipatterns".

## Features without a rule

- `DataValidator` resolved per call or in a function: `repo/no-di-in-class` and `repo/no-di-in-function` report it.
- `{ required: true }`, whole query and header parts, filters, hydrators, body limits: `arguments.md`.
- `extractSchema()`, `schemaOfClass()`, `getRegisteredSchema()`: reads without a pitfall of their own.
- `isStandardSchema()`, `toValidationErrors()`, `standardOutcome()`: for tools that handle schemas themselves.
- `validation.allErrors`, `validation.messages`: a choice of the application without a wrong value.
- The schema of a model: area `orm`.
