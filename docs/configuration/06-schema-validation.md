# Schema validation

Every module can register a JSON schema for its config section. The configuration checks each section against its schema at boot, fills defaults, coerces types and fails the boot with one `InvalidConfiguration` that lists every bad value by its full path. A schema registered after boot is checked at once.

## How it works

At boot, in `FrameworkConfiguration.resolve()`:

1. **`initValidator()`** creates one Ajv 8 instance with `allErrors`, `removeAdditional: true`, `useDefaults: true`, `coerceTypes: true` and `$data: true`, adds `ajv-formats`, and declares the `$configurationModule` keyword. `ajv-merge-patch` (`$merge`, `$patch`) and `ajv-keywords` are installed when the first schema that names one of their keywords is checked; `addKeywordPluginsOnUse(ajv)` does the same for any Ajv instance: call it after adding your own formats and keywords. A `macro` or `code` keyword, a vocabulary, or a plugin keyword name defined or removed after it, and a schema or keyword given to the Ajv constructor, install the plugins first, as an eager install would have. A plugin keyword the instance already defines is kept; a failed install is retried on the next schema.
2. **`validate()`** collects the `__configurationSchema__` values of the configuration's container and of every ancestor, nearest first. Schemas that are the same object, or share an `$id`, count once.
3. For each schema, **`checkModule()`** reads the value at `$configurationModule`:
   - `undefined`: validates `{}`. When that passes, `{}` with the schema defaults is stored at the path, unless no default filled it and another schema over that path refuses an empty section: that schema would judge a section nobody set. When `{}` fails, a warning is logged and the path stays unset.
   - anything else (`null` included): validates a deep copy first, then walks the copy for a non-finite number. Only when the copy passes both is the stored value validated in place, which applies defaults and coercion. Each key the copy lost to `removeAdditional` is logged once as a warning (see [Removed keys](#removed-keys)).
4. Violations of all schemas are logged and thrown together as `InvalidConfiguration`. The configuration's resolve rejects and DI does not cache it. Before it rejects, it calls `InternalLogger.flush()`. At the app's first boot no logger can start without a configuration, so the buffered startup lines, one `Invalid configuration at <path> ( schema <schema> ): <message>` line per violation among them, go to the console right away. This needs the `InternalLogger` bootstrapper to have run (see [Buffer flush and exit dump](../internal-logger/02-buffer-flush-and-exit-dump.md)).

After boot, `registerConfigurationSchema(schema, container)`:

1. adds the schema to `container` as a `__configurationSchema__` value, unless the same object or `$id` is already there;
2. finds the configuration of the nearest container in the lineage that registers a `Configuration`;
3. when that configuration is resolved (or validated and about to be cached), calls `validateModule(schema)`:
   - pass: defaults and coercion are applied, and a module refused earlier is released;
   - fail: the module is marked refused and `InvalidConfiguration` is thrown. Every later `get()` of a path inside the module throws the same error until a check passes.
4. When that configuration is registered but not resolved yet, the schema is applied when it boots.

```mermaid
sequenceDiagram
  participant M as Module or Bootstrapper
  participant DI
  participant FC as FrameworkConfiguration
  M->>DI: register(schema).asValue('__configurationSchema__')
  DI->>FC: resolve()
  FC->>FC: validate(): checkModule(schema) for every schema in the lineage
  alt all pass
    FC-->>DI: resolved, defaults applied
  else violations
    FC-->>DI: throw InvalidConfiguration(violations)
  end
  M->>FC: registerConfigurationSchema(lateSchema) after boot
  FC->>FC: validateModule(lateSchema)
```

### Runtime changes

After boot, every change to the tree is checked against the schemas of the modules it reaches:

1. `set(path, value)` and `merge(path, value)` take the registered schemas whose `$configurationModule` is at, under or above `path`. `mergeSource()` takes the schemas under the top-level keys its source returns. `load()` takes every schema.
2. The change runs on a deep copy of those modules first, and each module of the copy is validated. A violation throws `InvalidConfiguration` and nothing is applied: the stored values stay, `mergeSource()` does not add the source, and `load()` keeps the previous tree.
3. When every module passes, the change is applied and each module is validated in place: defaults and coercion are filled, and a module a late schema refused is released.

A path that no schema covers is written unchecked. Nothing is checked during `resolve()` before the boot check, nor while `load()` rebuilds the tree; it checks the finished tree once.

## Configuration

A schema is a JSON Schema (draft-07, as Ajv 8 reads it) with one extra keyword:

| Keyword | Type | Meaning |
| --- | --- | --- |
| `$configurationModule` | `string` | Dotted path of the section the schema checks: `'mailer'`, `'authn.audit'`. |
| `$id` | `string` | Recommended. Names the schema in violations and deduplicates registrations. Must be unique. |

```ts
export const MAILER_SCHEMA = {
  $id: 'spinajs/mailer.configuration.schema.json',
  $configurationModule: 'mailer',
  type: 'object',
  properties: {
    fromAddress: { type: 'string', format: 'email' },
    retryCount: { type: 'integer', minimum: 0, default: 3 },
    timeoutMs: { type: 'integer', minimum: 1, default: 2000 },
  },
  required: ['fromAddress'],
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Schemas | `__configurationSchema__` values, read from the container cache across the lineage | none | none | `registerConfigurationSchema(schema)`, `registerConfigurationSchemaAtImport(schema)` or `DI.register(schema).asValue('__configurationSchema__')`. |
| Validator | `FrameworkConfiguration.Validator` (protected Ajv instance), built by `initValidator()` | Ajv 8 with the options above | none | Subclass `FrameworkConfiguration`, call `super.initValidator()`, then add keywords or formats. See [Replacing the configuration service](09-replacing-the-configuration-service.md). |
| Error | `InvalidConfiguration` (extends `Error`) | none | none | Catch it around `DI.resolve(Configuration)` or `registerConfigurationSchema()`. |

`InvalidConfiguration` carries:

| Property | Type | Meaning |
| --- | --- | --- |
| `message` | `string` | `Invalid configuration: <path> <message> ( schema <name> ); ...` |
| `violations` | `ConfigurationViolation[]` | `{ path, schema, message }` per bad value. `path` is the full config path (`mailer.retryCount`), with JSON Pointer escapes decoded; for `required` and `additionalProperties` it names the key. `schema` is the `$id`, else the `$configurationModule`; for a value a [protocol](05-config-var-protocols.md) could not load, it is the protocol (`vault://`). |
| `validationExceptions` | `ErrorObject[] \| undefined` | The raw Ajv errors. Not set when an [options schema](#options-schemas) refuses an entry, or a protocol could not load a value. |

Register a schema in one of three ways:

| Function | When | On a bad value |
| --- | --- | --- |
| `registerConfigurationSchema(schema, container = DI.RootContainer)` | In code that runs after boot, for a schema known only then, or for a container other than the root one | Throws `InvalidConfiguration` when the configuration is already resolved. |
| `registerConfigurationSchemaAtImport(schema, container = DI.RootContainer)` | At the top level of the module that holds the schema: the usual way | Never throws `InvalidConfiguration`; the violations are logged and reads of the module throw. |
| `DI.register(schema).asValue('__configurationSchema__')` | Before the configuration resolves | Failed at boot only; no late check. |

### Schemas: register for a module

Register once, at import, right below the schema. A module loaded before the configuration resolves has its values checked at boot, a later one at once. `DI.clearCache()` keeps the registration: it clears resolved instances, not registered values. Only `DI.uncache('__configurationSchema__')` drops it, which a test may do to isolate itself; it then registers its schemas again with `registerConfigurationSchema()`.

```ts sample
import { DI } from '@spinajs/di';
import { Config, Configuration, registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export const MAILER_SCHEMA = {
  $id: 'spinajs/mailer.configuration.schema.json',
  $configurationModule: 'mailer',
  type: 'object',
  properties: {
    fromAddress: { type: 'string', format: 'email', default: 'no-reply@example.com' },
    retryCount: { type: 'integer', minimum: 0, default: 3 },
  },
};

registerConfigurationSchemaAtImport(MAILER_SCHEMA);

class Mailer {
  // always set: the schema default fills it when no file does
  @Config('mailer.retryCount')
  protected RetryCount: number;

  public get retries() {
    return this.RetryCount;
  }
}

async function main() {
  await DI.resolve(Configuration);
  console.log(DI.resolve(Mailer).retries);
}

void main();
```

### Schemas: stop on a value a late module refuses

A module that a config file, a directory scan or a command imports registers its schema after the boot check. A value it refuses is logged and every read of that module throws, but the process goes on. An entry point that must stop instead registers the schemas again once those modules are loaded; `registerConfigurationSchema()` throws on the first refused one. The `spinajs` bin does this before it runs a command.

```ts
import { CONFIGURATION_SCHEMA, registerConfigurationSchema, type IConfigurationSchema } from '@spinajs/configuration';

for (const schema of DI.get(Array.ofType<IConfigurationSchema>(CONFIGURATION_SCHEMA.key)) ?? []) registerConfigurationSchema(schema);
```

### Schemas: refuse unknown keys

`additionalProperties: false` does not fail the boot: with `removeAdditional: true` the validator deletes the unknown key and the module passes. To make a typo an error, list the allowed keys with `propertyNames`:

```ts
export const PUMP_SCHEMA = {
  $id: 'app/pump.configuration.schema.json',
  $configurationModule: 'pump',
  type: 'object',
  propertyNames: { enum: ['host', 'port'] },
  properties: {
    host: { type: 'string' },
    port: { type: 'integer', default: 502 },
  },
};
```

A config file with `pump: { host: 'pump.local', prot: 503 }` fails the boot with `pump.prot property name is invalid: must be equal to one of the allowed values`. List only the keys you set yourself: the file sources add nothing to a loaded module.

### Schemas: refuse a key a release removed

A key that a new version no longer reads stays in the config files of the applications that upgrade. Keep it in the schema, refused with `not: {}`, and say in its `description` what to do instead:

```ts
export const MAILER_SCHEMA = {
  $id: 'spinajs/mailer.configuration.schema.json',
  $configurationModule: 'mailer',
  type: 'object',
  properties: {
    fromAddress: { type: 'string', format: 'email' },
    sender: { not: {}, description: 'Removed in 4.0: set mailer.fromAddress.' },
  },
};
```

The description is the message of the violation: a config with `mailer.sender` fails the boot with `Invalid configuration: mailer.sender Removed in 4.0: set mailer.fromAddress. ( schema spinajs/mailer.configuration.schema.json )`. Every other violation keeps the message of Ajv. A schema reached through a `$ref` to another `$id` keeps it too.

### Validator: add a keyword

```ts sample
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration, InvalidConfiguration } from '@spinajs/configuration';

class StrictConfiguration extends FrameworkConfiguration {
  protected initValidator(): void {
    super.initValidator();
    this.Validator.addFormat('cron', /^(\S+\s+){4}\S+$/);
  }
}

async function main() {
  DI.register(StrictConfiguration).as(Configuration);
  DI.register({
    $id: 'app/jobs.schema.json',
    $configurationModule: 'jobs',
    type: 'object',
    properties: { cleanup: { type: 'string', format: 'cron', default: '0 3 * * *' } },
  }).asValue('__configurationSchema__');

  try {
    await DI.resolve(Configuration);
  } catch (err) {
    if (err instanceof InvalidConfiguration) {
      err.violations.forEach((v) => console.error(`${v.path}: ${v.message} (${v.schema})`));
    }
    throw err;
  }
}

void main();
```

## Options schemas

A section schema cannot describe a list whose entries pick a class by name (`{ service: 'FtpStore', host: '...' }`): each class takes other options, and an application may add a class of its own. `@OptionsSchema(schema)` puts the schema on the class. `@AutoinjectService` and `@AutoinjectNamedServices` check every entry against the class it names, just before they create the instance; the constructor gets a checked copy with defaults and coercion applied.

A subclass inherits the check. To add options, it declares a schema with its own keys only:

```ts sample
import { DI, IMappableService, Injectable, NewInstance } from '@spinajs/di';
import { AutoinjectService, Configuration, OptionsSchema } from '@spinajs/configuration';

// In a package:
export interface FtpStoreOptions {
  service: string;
  name: string;
  host: string;
  port: number;
  password?: string;
}

export abstract class Store implements IMappableService {
  public abstract ServiceName: string;
}

@NewInstance()
@Injectable(Store)
@OptionsSchema({
  type: 'object',
  required: ['host'],
  properties: {
    host: { type: 'string' },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 21 },
    password: { type: 'string' },
  },
})
export class FtpStore extends Store {
  public ServiceName: string;

  constructor(protected Options: FtpStoreOptions) {
    super();
    this.ServiceName = Options.name;
  }
}

// In the application:
interface PartnerStoreOptions extends FtpStoreOptions {
  partnerId: string;
  retries: number;
}

@NewInstance()
@Injectable(Store)
@OptionsSchema({
  type: 'object',
  required: ['partnerId'],
  properties: {
    partnerId: { type: 'string' },
    retries: { type: 'integer', minimum: 0, default: 3 },
    port: { type: 'integer', default: 2121 },
  },
})
export class PartnerStore extends FtpStore {
  constructor(protected override Options: PartnerStoreOptions) {
    super(Options);
  }

  public describe() {
    return `${this.Options.host}:${this.Options.port}, partner ${this.Options.partnerId}, ${this.Options.retries} retries`;
  }
}

export class Exchange {
  // app.stores: [{ service: 'PartnerStore', name: 'acme', host: 'ftp.acme.example', partnerId: 'A-17' }]
  @AutoinjectService('app.stores', Store)
  protected Stores: Map<string, Store>;

  public describe(name: string) {
    return (this.Stores.get(name) as PartnerStore).describe();
  }
}

async function main() {
  await DI.resolve(Configuration);
  console.log(DI.resolve(Exchange).describe('acme')); // ftp.acme.example:2121, partner A-17, 3 retries
}

void main();
```

An entry without `partnerId` is refused with `Invalid configuration: app.stores.0.partnerId must have required property 'partnerId' ( entry acme, class PartnerStore )`.

`checkOptions(type, options, path?)` runs the same check. Call it where your code creates such an instance itself, in a factory or a test. It works without a resolved configuration and returns the options type it was given:

```ts
const store = new FtpStore(checkOptions(FtpStore, { service: 'FtpStore', name: 'test', host: 'localhost' } as FtpStoreOptions));
```

- Every schema in the class chain applies, base class first; a class without one in the middle changes nothing. Where two declare a default for the same key, the subclass default is used. A subclass cannot relax a rule of its base.
- A class with no schema in its chain gets the entry as it is, the same object.
- The schemas are those of the class DI builds. After `DI.register(PartnerStore).as(FtpStore)`, an entry that names `FtpStore` is checked as a `PartnerStore`. A factory registered over `FtpStore` gets the options checked against `FtpStore`. Code that resolves such a class itself finds the class to check with `container.getImplementation(type) ?? type`.
- A refused entry throws `InvalidConfiguration` with the path, the entry's `name`, the class and each bad key. Values are left out, because entries hold passwords. Two things a message can repeat: a map key, and the value a `$data` rule reads (`minimum: { $data: '1/min' }`), so point `$data` at no secret.
- A key no schema in the chain declares under its top-level `properties` is logged as a warning, with the nearest declared key as a hint, and passed on. `service` and `name` are always declared.
- Leave `additionalProperties: false` out of the top level: it refuses `service`, `name` and every key a subclass adds. In a nested object it refuses an unknown key; nothing is removed.
- `null` counts as a key that is not set, also when a `ConfigVar` reads it: the key is left out, gets its default, or is refused where it is `required`. A `null` inside an array stays and is coerced (`''`, `0` or `false`).
- `ConfigVar`s are read for the check, so the schema sees their values and the instance keeps those: a value that changes later does not reach it.
- Only plain objects and arrays are copied. Functions, class instances and buffers are passed on by reference. The configuration tree does not change.
- The checked options reach the constructor only. A class that reads its settings through `@Config` sees neither the defaults nor the coercion of its `@OptionsSchema`: declare such settings in the schema of their section.
- A bare name (`target: 'FtpStore'`) is checked as an entry without options. The constructor gets the defaults, or `undefined` when no default filled anything.
- Options schemas are checked with the Ajv options of the configuration except `removeAdditional`, each by an instance of its own: a format or keyword added in `initValidator()` is unknown to them.
- `$id` is optional; it names the schema in `violations`. Two schemas may share one, as two installed copies of a package do. A `$ref` reaches its own schema only, by `#/...` or by `$id`, never the schema of another class.
- `@AutoinjectNamedService(s)` and `resolveNamedService(s)()` pass no entry to the constructor, so they check nothing. `BrowserFrameworkConfiguration` has no schema validation, and the browser entry exports neither `@OptionsSchema` nor `checkOptions()`.

## Removed keys

Where a schema sets `additionalProperties: false`, the validator's `removeAdditional` deletes every key the schema does not declare instead of refusing it. The configuration logs one warning per deleted key on the `Configuration` logger, with the full path, the schema and, when a declared key is close, a suggestion:

```text
Configuration key users.emailDomains.apply.registraton is not declared by schema spinajs/users-email-domains.configuration.schema.json and was removed; did you mean registration?
```

The log entry carries the fields `path`, `schema` and, when there is one, `suggestion`.

- The warning is written for a value that passes. A refused value fails the boot, or the `set()`, with its violations instead.
- It covers every way a value arrives: config files, other sources such as `@spinajs/configuration-db-source`, `set()`, `merge()`, `mergeSource()`, `load()` and a schema registered after boot.
- It reports removed keys only. A key under a section no schema declares, or under a schema that does not set `additionalProperties: false` there, is kept and not reported.
- One warning per schema and key for the life of the configuration: a reload, a repeated `set()` or a polled database row does not repeat it.
- A key inside a `oneOf` or `anyOf` of closed objects is removed by every branch that does not declare it, also when another branch does, and is reported like any other removed key. Describe such a value with one object and `propertyNames`, or with `if` / `then`.
- The path names every object above the key, map keys included: do not use a secret as a map key.
- To refuse an unknown key instead, list the allowed keys with `propertyNames: { enum: [...] }` (see [Schemas: refuse unknown keys](#schemas-refuse-unknown-keys)).

## Important behaviour

- Validation **changes** the config: defaults are filled, types are coerced (`'7'` becomes `7` for an `integer`), and properties outside the schema are removed where the schema sets `additionalProperties: false`. Each removed key is logged as a warning, once per configuration; the boot does not fail. Use `propertyNames` to refuse them instead (see [Schemas: refuse unknown keys](#schemas-refuse-unknown-keys)).
- **A validated module never holds a non-finite number.** A string that coerces to one (`'Infinity'`, `'-Infinity'`, `'1e999'`, often an environment variable) is a violation at its path with the message `must be a finite number`; Ajv alone would accept it and skip `minimum`, `maximum` and every other number rule. The check walks the whole validated module, so a literal `Infinity` or `NaN` a JS config file puts under a key the schema does not type is refused too. `ConfigVar`s the schema does not read are not loaded for it. The walk is `findNonFinite()`, the same one `@spinajs/validation` runs on request data.
- **A `ConfigVar` that reads `null` or `undefined` (not ready yet) reads as the schema default of its key** until it has a value, also in a nested object or a list entry. As for an absent key, the schema default goes before a default given at the read (`get(path, value)`, `@Config(path, { defaultValue })`). The default is found through `properties`, `items` and `additionalProperties` only, not inside `allOf`, `then` or a `$ref`, and it is not coerced: give it the type of the key. A value inside a [branch](11-configuration-branches.md) gets no default.
- Without a schema default such a `ConfigVar` reads `null`, and it is never replaced by its coercion: a key typed `string` keeps the var instead of `''`.
- A failing check leaves the stored value untouched: it is checked on a copy first. Defaults and coercion apply only to a value that passes.
- A refused first boot prints its violations to the console before the resolve rejects (when the root `Configuration` and a `__log__` logger are already up, as for a later child configuration, they go to that logger instead), so they appear even when the entry point calls `process.exit()` in its `catch`. Without the `InternalLogger` bootstrapper run first, nothing is printed and only the thrown `InvalidConfiguration` carries them.
- `null` counts as configured. `{ mailer: null }` is a violation of an object schema, not an unconfigured module.
- An unconfigured module gets its defaults only when `{}` passes the schema. With a `required` key and no default, the module stays `undefined` and only a warning is logged; the boot does not fail.
- Defaults inside a nested object are filled only when that object exists. An absent nested object is not validated, so its properties get no defaults and `get()` returns `undefined` for them. Give every nested object whose properties have defaults `default: {}`: the `{}` is set first and then filled. Every level needs it; `default: {}` on `smtp` alone leaves `smtp.tls` absent. See [Patterns and antipatterns](#patterns-and-antipatterns).
- A nested object with `default: {}` and a `required` key makes that key mandatory: a module without the object is a violation, and an unconfigured module stays `undefined` because `{}` no longer passes.
- `default` at the schema root fails the boot with a plain `Error` (`strict mode: default is ignored in the schema root`). It is not needed: an unconfigured module is validated as `{}`.
- `set()`, `merge()`, `mergeSource()` and `load()` validate the modules they change (see [Runtime changes](#runtime-changes)). A refused change throws `InvalidConfiguration` and is not applied.
- A schema registered in an ancestor container applies to a child's configuration. A schema registered in a child does not apply to the parent's.
- Two different schemas with the same `$id` count as one: the first one found (nearest container first, or first registered) is used and the other is ignored.
- A late schema that refuses a value makes reads of that module throw, but not the import: `registerConfigurationSchemaAtImport` swallows the error so other modules loaded with it still load.
- A late schema registered on a container whose own configuration is registered but not resolved does not check the parent's configuration; it waits for its own.
- Only `FrameworkConfiguration` and its subclasses run schemas. A custom `Configuration` implementation and `BrowserFrameworkConfiguration` ignore them.
- Validation reads only the `ConfigVar`s under keys the schema names; other lazy values stay lazy.
- `$data` references are supported: `maximum: { $data: '1/max' }`.

## Best practices

- Give every schema a unique `$id` with your package name in it; violations name it.
- Put defaults in the schema, not in `@Config` options, so `get()`, `@Config` and other readers agree.
- Call `registerConfigurationSchemaAtImport` once, in the module that defines the schema. A `Bootstrapper` for it is not needed.
- Catch `InvalidConfiguration` in your entry point and print `violations`, one per line.

## Patterns and antipatterns

```ts
// Don't: a default here is invisible to Configuration.get() and to other readers
@Config('mailer.retryCount', { defaultValue: 3 })
protected RetryCount: number;

// Do: the schema default is written into the config at boot
// { $configurationModule: 'mailer', properties: { retryCount: { type: 'integer', default: 3 } } }
@Config('mailer.retryCount')
protected RetryCount: number;
```

```ts
// Don't: with no `mailer.smtp` in the config, get('mailer.smtp.port') is undefined
const smtp = { type: 'object', properties: { port: { type: 'integer', default: 587 } } };

// Do: `default: {}` creates the object, then its defaults fill it: { smtp: { port: 587 } }
const smtp = { type: 'object', default: {}, properties: { port: { type: 'integer', default: 587 } } };
```

```ts
// Don't: copy the schema range into code
if (retryCount < 0) throw new Error('mailer.retryCount must be >= 0');
configuration.set('mailer.retryCount', retryCount);

// Do: set() checks the mailer schema, throws InvalidConfiguration and keeps the old value
configuration.set('mailer.retryCount', retryCount);
```

## Examples

### Fail fast with a readable report

```ts sample
import { DI } from '@spinajs/di';
import { Configuration, InvalidConfiguration } from '@spinajs/configuration';

async function main() {
  try {
    await DI.resolve(Configuration);
  } catch (err) {
    if (!(err instanceof InvalidConfiguration)) throw err;
    for (const v of err.violations) {
      console.error(`config ${v.path}: ${v.message} [${v.schema}]`);
    }
    process.exit(1);
  }
}

void main();
```

## Related

- [Configuration service](01-configuration-service.md#how-it-works): where validation runs in the boot.
- [Injecting config values](07-injecting-config-values.md): reading validated values.
- [`@spinajs/validation`](../validation/README.md): validates request data; a separate Ajv instance.
- [`@spinajs/configuration-http`](../configuration-http/README.md): validates runtime edits of exposed values.
