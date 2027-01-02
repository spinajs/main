---
area: http
paths:
  - 'packages/validation/src/**'
  - 'packages/http/src/route-args/manifest-schema.ts'
imports:
  - '@spinajs/validation'
  - '@spinajs/di'
symbols:
  - 'DataValidator'
  - 'SchemaSource'
  - 'FileSystemSource'
  - 'SchemaProvider'
  - 'SCHEMAS'
  - '__schemas__'
  - 'addSchema'
  - "@Schema('"
  - '$ref'
  - 'createAjv'
---

# HTTP reviewer: schema sources, formats and the validation package

Where a schema with an id comes from, schemas that users define, schema providers for the API document, own formats and keywords, a
replaced `DataValidator`, and changes inside `packages/validation`. How a schema is written, which method checks data and what an
error holds are in `validation.md`. The API document made from the schemas is in `api-docs.md`.

## Read first

- `../_common.md`
- `packages/validation/CLAUDE.md`, when the pull request changes `packages/validation`
- `docs/validation/README.md`, then by feature: options `02`, schemas made at run time `04`, sources `05`, providers `06`, errors
  `07`, own formats and keywords `08`, the build manifest `10`

## Where schemas come from

### HTTP-SOURCE-01 (block): a schema with an id is registered before the first check, and its source cannot stop the boot

**Why:** the sources are read once, when `DataValidator` resolves. An id that came later, or never, throws on the first request. A
source that throws stops every service that uses the validator.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `SchemaSource` with `@Injectable(SchemaSource)` and `Load()` | schemas that a package ships, in code, a table or a registry service | schemas that change while the application runs |
| files below `system.dirs.schemas` | schemas of an application that are kept as `.json` or `.mjs` | a folder with other code: every `.js` file there is executed |
| object `@Schema({...})` | a schema of one DTO; needs no source | a schema that others reference |
| `addSchema()` | a schema that appears after startup, see HTTP-SOURCE-02 | schemas that are known at startup |

**Find:** for each `$ref`, `@Schema('<$id>')` and `validate('<$id>', ...)` find the place that registers the id, and the import that
loads that module at startup. Read `Load()` of each source.
**Break:**
- no source registers the id, or nothing imports the module of the source;
- a schema has no `$id`: it is logged and dropped. Or the `$id` exists already: the first one wins, the new one is skipped;
- `Load()` lets an error of a network, a table or a file pass. Catch and log it, and return what there is;
- `system.dirs.schemas` points to a compiled source tree;
- a subclass of `FileSystemSource` is registered without `DI.unregister(FileSystemSource)`: both run.
**Source:** `docs/validation/05-schema-sources.md`, "Important behaviour" and "`SchemaSource`: custom implementation";
`docs/validation/recipes/03-share-schemas.md`, "Pitfalls".

### HTTP-SOURCE-02 (block): a schema that users define is checked, belongs to its tenant and can be replaced

**Why:** there is one registry for the whole process. A broken schema throws on every later check, `addSchema()` keeps the old
schema without an error, and an id without the tenant lets one customer change the form of another.
**Find:** follow a stored or submitted schema from the write to `addSchema()`, and the id from its parts.
**Break:**
- `addSchema()` or a save without `validateSchema()` before it, or with its result ignored;
- a changed schema is added without `removeSchema(id)` first;
- the id holds no tenant, or comes from the `$id` of the submitted schema;
- the id is no address that Ajv accepts, such as `urn:x`. `http://forms/tenants/42/order.schema.json` works;
- the change stays in one process: others need a load at startup (`SchemaSource`) and a message, see the area `hooks-events`.
**Not a break:** `tryValidateRuntimeSchema()` with the schema read from the table for each call: it registers nothing.
**Source:** `docs/validation/04-runtime-schemas.md`, "Important behaviour" and "Patterns and antipatterns";
`docs/validation/recipes/06-runtime-schemas.md`, "Pitfalls".

### HTTP-SOURCE-03 (block): a `SchemaProvider` answers only for its own names, with a copy

**Why:** the first provider that answers a name wins. One that answers every name hides the models and DTOs of other packages in the
API document. `http-swagger` writes into the object it gets.
**Choices:** `@Schema` on a class needs no provider. For one named shape without a class use
`DI.register(schema).asMapValue('__schemas__', 'IAuditEntry')`. Write a provider for a whole family of names. Override
`getResponseSchema()` only when the API gives back another shape than it takes.
**Find:** read `getSchema()` for an unknown name and for `toString`. Look at what it returns: the stored object or a copy.
**Break:**
- a default schema for unknown names, instead of `undefined`;
- `map[name]` without `Object.hasOwn()`;
- the shared schema object is returned, or an object of `DtoSchemaProvider` is changed without `structuredClone()`;
- a subclass of `DtoSchemaProvider` is registered and the original is not unregistered: the original answers first.
**Source:** `docs/validation/06-schema-providers.md`, "The `SchemaProvider` contract", "`DtoSchemaProvider`: extend it" and
"Patterns and antipatterns".

## Own formats, keywords and a replaced validator

### HTTP-KEYWORD-01 (block): a format or keyword is added in `createAjv()`, and only when none of the shipped ones fits

**Why:** there are several Ajv instances. A format added to one of them throws `unknown format` for strict and run-time schemas.
**Choices:**

| Option | Fits |
| --- | --- |
| formats of `ajv-formats`, and `decimal` for exact decimal text | email, uri, uuid, date, date-time, IP address, money as text |
| keywords of `ajv-keywords` and `$merge`, `$patch` | ranges, unique keys, trimming, variants of a schema |
| `pattern` | a shape that one schema uses |
| `ajv.addFormat()` | a shape of one value that several schemas use, or a checksum |
| `ajv.addKeyword()` with a prefix (`acmeCartonOf`) | a check with a parameter |

**Find:** read the subclass of `DataValidator`, its registration and who resolves the validator before it. For each new format and
keyword look for a shipped one.
**Break:**
- `createAjv()` does not start from `super.createAjv(options)`: plugins and safety checks are lost;
- a format or keyword is added to `this.Validator` after `super.resolve()`;
- `DI.register(Mine).as(DataValidator)` runs after the first resolve, or in a module that nothing imports at startup;
- the class is registered under its own name only, or declares a field called `StrictValidator` or `Options`;
- a keyword puts the checked value into `params` or `message`: custom keywords are not cleaned;
- the format is used in a JSDoc tag, a socket contract or a configuration schema: their validators do not know it.
**Source:** `docs/validation/08-customizing-the-validator.md`, "`DataValidator`: custom implementation" and "Important behaviour";
`docs/validation/recipes/05-custom-format-and-keyword.md`, "Variations" and "Pitfalls".

### HTTP-KEYWORD-02 (block): an override of a check passes on everything it got

**Why:** the number of arguments decides what is checked, and `{ coerceTypes: false }` keeps values as sent. An override that drops
one of them changes what is stored, or makes every one-argument call fail.
**Find:** compare each overridden method with `packages/validation/src/validator.ts`: overloads, arguments, options, result.
**Break:**
- `super.tryValidate(a, b)` is called for a call with one argument;
- `options` of `tryValidate()` is not passed on;
- metrics or extra rules are only in `validate()`, or only in `tryValidate()`: they do not call each other, nor
  `tryValidateRuntimeSchema()`. `validateAsync()` and the routes do not go through them either;
- the subclass holds data of one request: there is one instance for the process;
- a failed check is turned into success, or a metric label holds a value of the data.
**Source:** `docs/validation/08-customizing-the-validator.md`, "Wrap validation: count failures per schema" and "Members meant for
subclasses".

## Changes inside the package

### HTTP-SOURCE-20 (block): no error leaves the package with a value of the checked data

**Why:** `http` sends these errors to clients and writes them to logs.
**Find:** follow each new or changed path that returns or throws an `IValidationError`, also for Standard Schemas, compile errors
and the manifest. Look at new keywords that build `params` or a message.
**Break:**
- a path without `sanitizeError()`, or an error object that is spread together with `data`, `schema` or `parentSchema`;
- a keyword whose rule can come from `$data` is missing in `VALUE_BEARING_KEYWORDS`;
- the text of a library error is passed on;
- `schema` of `ValidationFailed` becomes enumerable.
**Source:** `packages/validation/CLAUDE.md`, "Invariants"; `packages/validation/test/no-value-echo.test.ts`.

### HTTP-SOURCE-21 (block): missing data, an unknown id and a broken schema never pass

**Why:** the callers trust "valid". A silent pass opens every route that uses the schema.
**Find:** read each new early return, `catch` and `??` in `validator.ts`, `manifest-source.ts` and `manifest-schema.ts`.
**Break:**
- `[true, null]` or a plain return when the data is `null` or `undefined`, or the schema was not found;
- a caught compile error that lets the data through. Only too deep nesting (`isTooDeep`) becomes a failed check;
- a schema that the manifest validator cannot enforce is accepted instead of refused.
**Not a break:** a route argument that is absent and not required: `RouteArgs` skips the check. In mode `prefer` an argument whose
schema cannot be compiled stays unchecked, with an error in the log.
**Source:** `packages/validation/CLAUDE.md`, "Invariants"; `docs/validation/10-manifest-validation.md`, "Schemas it refuses";
`docs/http/04-route-arguments.md`, "Validation from the manifest".

### HTTP-SOURCE-22 (block): every Ajv instance has the same schemas, formats, keywords and forced options

**Why:** there are four kinds of instance: converting, strict, run-time and manifest. What one of them lacks throws, or is not
checked, only for some schemas.
**Find:** for a change of `createAjv()`, `register()`, `removeSchema()`, the options or the manifest's `ajv()`, go through the four
and check each. For an option compare `src/config/validation.ts` with `src/schemas/validation.ts`.
**Break:**
- a schema is added to or removed from `Validator` only;
- a format is not in `addSpinajsFormats()`, a replaced keyword not in `addSafeKeywords()`, or `addKeywordPluginsOnUse()` is not
  last;
- configuration can switch off `$data` or `verbose`;
- a strict id is checked on the converting instance, or the strict instance gets `coerceTypes` back;
- an instance for run-time schemas grows without its limit of 2000;
- `assertStockShape()` only logs, or a keyword replaced in `keywords.ts` is Ajv's own again: that one accepts a converted
  `-Infinity` or calls `valueOf` of hostile objects;
- a default is given in both files with two values, or a new option is in neither.
**Source:** `packages/validation/CLAUDE.md`, "Invariants" and "Where a change reaches further".

### HTTP-SOURCE-23 (block): schemas are recognised and registered as the other packages expect

**Why:** 18 packages depend on this one, and the decorator runs only once, at import.
**Find:** for a change of `decorators.ts`, `standard-schema.ts`, `resolveSchema()` or `ValidationFailed` look at the callers in
`http`, `http-socket`, `http-swagger`, `orm` and `client`.
**Break:**
- a Standard Schema is looked up after the branch for classes (an ArkType type is a function), or its output is used;
- `REGISTERED_SCHEMAS` becomes a container value: it must survive `DI.clearRegistry()`;
- the shape of `ValidationFailed.parameter` changes, while `http` and the client read it as the `errors` of a 400;
- `SchemaProvider` gets a new abstract method, or a consumer calls `getResponseSchema` without `?.`: a provider built against an
  older version lacks it.
**Source:** `packages/validation/CLAUDE.md`, "Invariants" and "Where a change reaches further";
`docs/validation/06-schema-providers.md`, "The `SchemaProvider` contract".

## Features without a rule

- `hasSchema()`, `getSchema()`: both compile the schema, and throw for one that cannot be compiled. A schema that passed
  HTTP-SOURCE-02 is safe to ask for.
- `closedRootProperties()`, `manifestSchemaKey()`, `UnenforceableSchema`: used by the code of `http` and `http-socket` only.
- `ModelSchemaProvider`: area `orm`.
- A name that two `@Schema` classes share: HTTP-SCHEMA-09 in `validation.md`.
- An Ajv instance beside `DataValidator`: HTTP-VALIDATOR-01 in `validation.md`.
