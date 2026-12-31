# Argument hydrators

An argument hydrator turns the raw value of a route argument into the object the action receives. Attach one to a type with `@Hydrator`, and every `@Query()`, `@Param()`, `@Body()`, `@Header()`, `@Cookie()`, `@Form()`, `@FormField()` or `@CsvFile()` argument of that type is built by it. Use it when `new Type(value)` is not enough: parsing a custom format, loading related data, picking a subclass.

## How it works

1. `@Hydrator(HydratorClass, ...options)` stores `{ hydrator, options }` as `custom:arg_hydrator` metadata on the decorated class.
2. When a route argument goes through `RouteArgs.tryHydrateParam()`, `getHydrator()` reads that metadata from the parameter's runtime type, or from the item type of `@Type(Array.ofType(X))`.
3. With a hydrator found, the raw value (after the [input filters](07-argument-input-filters.md)) is validated against the argument's schema first.
4. `DI.resolve(HydratorClass, options)` builds the hydrator; `options` become its constructor arguments.
5. `hydrator.hydrate(input, parameter)` returns the value the action receives. A thrown exception goes to the [error handler](11-error-handling.md).

Primitive types (`string`, `number`, `bigint`, `boolean`) never use a hydrator.

### `DateTimeHydrator`

`HttpBootstrapper.bootstrap()` attaches the **last registered** `DateTimeHydrator` to luxon's `DateTime`, so a `@Query() from: DateTime` argument works with no decorator:

| Input | Result |
| --- | --- |
| absent: no key or field, `null`, an empty or blank string | `undefined` for an optional argument, else `DateTime.invalid('no iso or unix timestamp')` (see below) |
| a number or numeric string | `DateTime.fromSeconds(value)` (Unix seconds) |
| a string starting with `Date:` | `DateTime.fromHTTP(rest)` |
| any other string | `DateTime.fromISO(value.trim())` |
| anything else (a boolean, an array, an object) | 400 |

A value that was sent but does not give a valid `DateTime` (garbage text, an SQL or RFC 2822 date, seconds out of luxon's range, `Infinity`, `true` or `false`, an array, also of one element, or a repeated query key, an object) throws `BadRequest` "Argument '<name>' is not a valid date", which answers 400; the message does not echo the value. An absent argument is not refused: no query key, header or body field, `null` (`{"at": null}`), and an empty or blank string (`?at=`, an empty form field). `0` is a value: the epoch. When the app runs with a manifest (see [validation from the manifest](04-route-arguments.md#validation-from-the-manifest)) that declares the argument optional (`@Query() at?: DateTime`, or a default value `@Query() at: DateTime = DateTime.now()`), the action receives `undefined`, so a default value applies. A required argument, and every argument when no manifest is in effect (`system.manifest.mode` `off`, or `prefer` without a manifest), receives `DateTime.invalid('no iso or unix timestamp')`: only the manifest knows that an argument is optional. With `strictNullChecks` TypeScript records `at: DateTime | undefined` as `Object` in the decorator metadata. With a manifest built with schemas (not `spinajs build --no-schemas`) the argument is still read as a `DateTime`: the manifest's schema names luxon's `DateTime` for it. `at: DateTime | null` is not: it is required, and its `null` reaches the action as `null`. A date sent for it is `JSON.parse`d, so an ISO date answers 400; declare it `at?: DateTime | null` or `DateTime | null | undefined` instead, which is read as a `DateTime` and receives `undefined` for `null`, as `at?: DateTime` does. An argument marked `{ required: true }` is not read this way either. Without such a manifest no hydrator runs for it and the value is `JSON.parse`d, so write `at?: DateTime` there. A `@Body()` `DateTime` argument is always read from the body field of its name, also when it is the only `@Body()` argument of the route: `@Body() at?: DateTime` reads `body.at`, and `{}` or `{"other": 1}` is an absent date, never the whole body (see [route arguments](04-route-arguments.md)).

A number is always read as seconds, also for a model column declared `@DateTime({ unit: 'milliseconds' })` in `@spinajs/orm`. Clients that send epoch milliseconds need a custom hydrator, see [below](#datetimehydrator-custom-implementation).

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Hydrator(hydrator, ...options)` | class | `hydrator`: an `ArgHydrator` class; `options`: constructor arguments for it | Every route argument of this type is built by the hydrator. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ArgHydrator` (abstract) | No token: the class named in `@Hydrator` is resolved with `DI.resolve(Class, options)`; singleton unless decorated `@NewInstance()` | none | `DateTimeHydrator`; `DbModelHydrator` and `RelationResolverHydrator` in `@spinajs/orm-http` | Extend `ArgHydrator`, implement `hydrate()`, name it in `@Hydrator`. To swap the hydrator of a type you do not own, `DI.register(Mine).as(TheirHydrator)`. |
| `DateTimeHydrator` | Key `'DateTimeHydrator'` (its class name), `@Injectable()`, singleton; read by `HttpBootstrapper` with `DI.getRegisteredTypes(DateTimeHydrator)`. | `DateTimeHydrator` | | `DI.register(Mine).as('DateTimeHydrator')` **before** the bootstrappers run; the last registered type is attached to `DateTime`. |

### `ArgHydrator`: custom implementation

`hydrate(input, parameter)` receives the filtered raw value: a string for query, URL and header values (JSON text for objects), a parsed object for JSON bodies. `parameter` is the `IRouteParameter` with `Name`, `RuntimeType`, `Schema` and `Options`, and `Required`: the manifest's `required` for the argument (`false` for `at?: T` or a default value), `undefined` when no manifest describes it.

```ts sample
import { NewInstance } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { ArgHydrator, BaseController, BasePath, Get, Hydrator, IRouteParameter, Ok, Query } from '@spinajs/http';

/** Parses "<amount> <currency>", eg. "19.99 EUR", into integer minor units. */
@NewInstance()
export class MoneyHydrator extends ArgHydrator {
  constructor(protected AllowedCurrencies: string[]) {
    super();
  }

  public async hydrate(input: unknown, parameter: IRouteParameter): Promise<Money> {
    const match = /^(\d+(?:\.\d{1,2})?)\s+([A-Z]{3})$/.exec(String(input).trim());
    if (!match || !this.AllowedCurrencies.includes(match[2])) {
      throw new InvalidArgument(`${parameter.Name} must look like "19.99 EUR" in ${this.AllowedCurrencies.join(', ')}`, parameter.Name);
    }
    return new Money(Math.round(Number(match[1]) * 100), match[2]);
  }
}

@Hydrator(MoneyHydrator, ['EUR', 'PLN', 'USD'])
export class Money {
  constructor(public readonly minorUnits: number, public readonly currency: string) {}
}

@BasePath('prices')
export class PricesController extends BaseController {
  /** GET /prices/convert?amount=19.99%20EUR */
  @Get('convert')
  public convert(@Query() amount: Money) {
    return new Ok({ cents: amount.minorUnits, currency: amount.currency });
  }
}
```

`MoneyHydrator` is `@NewInstance()` because it takes constructor options: a singleton would keep the options of whichever `@Hydrator` resolved it first.

A hydrator that reads one value, as `MoneyHydrator` reads one string, declares `public static override readonly ReadsValue = true`. Then the only `@Body()` argument of its type reads `body[name]`, as `DateTimeHydrator` does, and a body without that field is an absent value. Without it (the default `false`), the only `@Body()` argument receives the whole body when the body has no field of its name. `spinajs build` reads the flag too, for the wire format of the manifest and the generated client: it must be the literal `true` (`= true`, or the type `true`) on the hydrator class or the nearest base class that declares it. A type that inherits its `@Hydrator` from a base class reads the flag of that hydrator, at run time and in the build. A handler registered `.as(FromBody)` that overrides `readsValue(param)` changes both what a request reads and how the OpenAPI builder of `@spinajs/http-swagger` documents the body.

### `DateTimeHydrator`: custom implementation

Replace the date parsing for every `DateTime` argument, for example to read Unix **milliseconds** from JavaScript clients and to refuse unparsable dates. Extend `ArgHydrator` (or subclass `DateTimeHydrator`, exported from the package entry) and register your class under the string key `'DateTimeHydrator'`, which is the key the class registers under. A `@Body()` `DateTime` argument is read from the body field of its name whatever hydrator replaces this one, so the replacement need not declare `ReadsValue`.

```ts sample
import { DI } from '@spinajs/di';
import { BadRequest } from '@spinajs/exceptions';
import { ArgHydrator, IRouteParameter } from '@spinajs/http';
import { DateTime } from 'luxon';

export class StrictDateTimeHydrator extends ArgHydrator {
  public async hydrate(input: unknown, parameter: IRouteParameter): Promise<DateTime> {
    const text = String(input).trim();
    const value = /^\d{13}$/.test(text) ? DateTime.fromMillis(Number(text), { zone: 'utc' }) : DateTime.fromISO(text, { zone: 'utc' });

    if (!value.isValid) {
      throw new BadRequest(`${parameter.Name} must be an ISO date or Unix milliseconds`);
    }
    return value;
  }
}

// Before the bootstrappers run: HttpBootstrapper attaches the last type registered under 'DateTimeHydrator'.
DI.register(StrictDateTimeHydrator).as('DateTimeHydrator');
```

## Important behaviour

- With a hydrator, the **raw** value is validated, not the hydrated one. A schema on the type must describe the input format.
- A subclass of a hydrated class inherits the parent's hydrator unless it declares its own `@Hydrator`.
- A hydrator also runs for an absent value: `hydrate()` then gets `undefined` or `null`. Return `undefined`, or throw when the argument must be there.
- Hydrators are resolved per argument per request, from the root container. A singleton hydrator is built once.
- `DateTimeHydrator` treats every numeric string as Unix **seconds**: `?from=20260101` is a date in 1970.
- `DateTimeHydrator` answers 400 for a value that does not parse. An absent argument the manifest declares optional is `undefined`; without a manifest, or for a required argument, it is an invalid `DateTime`: check `isValid` there.
- Hydrators also run for each CSV row of `@CsvFile()` arguments and for `@Form()` objects.

## Best practices

- Mark a hydrator `@NewInstance()` when it takes options.
- Throw `InvalidArgument` or `BadRequest` for bad input; they answer 400. Any other error answers 500.
- Keep hydrators side-effect free; a policy or middleware may still refuse the request after hydration.

## Patterns and antipatterns

```ts
// Don't: converting inside every action repeats the parsing and the error handling.
@Get('convert')
public convert(@Query() amount: string) {
  const money = parseMoney(amount);
  // ...
}

// Do: hydrate once, by type.
@Get('convert')
public convert(@Query() amount: Money) {
  // amount is already a Money
}
```

## Examples

### Accept a date range as "2026-01-01..2026-01-31"

```ts sample
import { BadRequest } from '@spinajs/exceptions';
import { ArgHydrator, BaseController, BasePath, Get, Hydrator, Ok, Query } from '@spinajs/http';
import { DateTime, Interval } from 'luxon';

export class IntervalHydrator extends ArgHydrator {
  public async hydrate(input: unknown): Promise<ReportPeriod> {
    const [from, to] = String(input).split('..').map((x) => DateTime.fromISO(x));
    const interval = from && to ? Interval.fromDateTimes(from, to) : null;
    if (!interval || !interval.isValid) {
      throw new BadRequest('period must look like 2026-01-01..2026-01-31');
    }
    return new ReportPeriod(interval);
  }
}

@Hydrator(IntervalHydrator)
export class ReportPeriod {
  constructor(public readonly interval: Interval) {}
}

@BasePath('reports')
export class ReportsController extends BaseController {
  /** GET /reports/sales?period=2026-01-01..2026-01-31 */
  @Get('sales')
  public sales(@Query() period: ReportPeriod) {
    return new Ok({ days: period.interval.length('days') });
  }
}
```

## Related

- [Route arguments](04-route-arguments.md#validation-and-conversion): where hydration sits in the argument flow.
- [Argument input filters](07-argument-input-filters.md): run before the hydrator.
- [`@spinajs/orm-http`](../orm-http/README.md): `DbModelHydrator` loads models by primary key.
- [`@spinajs/di`](../di/README.md): lifetimes and resolve options.
