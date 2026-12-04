# Share methods between classes with mixins

Give unrelated classes the same group of methods without a common base class. `@use` copies the methods and accessors of other classes or object literals onto your class, and `@delegate` attaches one shared function. `@spinajs/orm` builds its query builders this way.

## When to use

- Several classes already extend different bases and need the same helpers, eg. API clients that extend their vendors' SDK classes.
- A behaviour is a set of methods over a few fields: retries, query strings, timestamps, soft delete.
- The class must also work in the browser: `use` and `delegate` are the only exports of the package's `browser` build.

## What you need

- Packages: `@spinajs/reflection`

## Steps

1. Write each mixin as a class whose methods read only fields the client declares. Declare those fields in the mixin with `!` so the methods type-check.
2. Declare an interface with the client's name that extends the mixins. Declaration merging then types the mixed-in methods.
3. In the client, decorate a property with `@use(...)`; by convention it is `this!: this`. Declare and initialize every field the mixins read, with the same types.
4. Use `@delegate(fn)` for a single function shared as a method.

```ts sample
import { delegate, use } from '@spinajs/reflection';

type Params = Record<string, string | number>;

/** Builds query strings over the client's DefaultParams. */
export class QueryStringSupport {
  public DefaultParams!: Params;

  public queryString(params: Params): string {
    const merged = { ...this.DefaultParams, ...params };
    return Object.entries(merged)
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
      .join('&');
  }
}

/** Retries a call up to the client's MaxAttempts. */
export class RetrySupport {
  public MaxAttempts!: number;

  public async withRetry<T>(call: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.MaxAttempts; attempt++) {
      try {
        return await call();
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError;
  }
}

function describeClient(this: { BaseUrl: string; MaxAttempts: number }): string {
  return `${this.BaseUrl} (up to ${this.MaxAttempts} attempts)`;
}

export interface ShippingApiClient extends QueryStringSupport, RetrySupport {}

export class ShippingApiClient {
  @use(QueryStringSupport, RetrySupport)
  this!: this;

  @delegate(describeClient)
  public describe!: () => string;

  public BaseUrl = 'https://api.shipping.example';
  public DefaultParams: Params = { apiVersion: '2026-01' };
  public MaxAttempts: number = 3;

  public async trackingUrl(parcel: string): Promise<string> {
    return this.withRetry(async () => `${this.BaseUrl}/track?${this.queryString({ parcel })}`);
  }
}

async function main() {
  const client = new ShippingApiClient();
  console.log(client.describe());
  console.log(await client.trackingUrl('PL-77812'));
  // https://api.shipping.example (up to 3 attempts)
  // https://api.shipping.example/track?apiVersion=2026-01&parcel=PL-77812
}

void main();
```

## How it works

- `@use` runs once, when the class is defined. It walks the mixins and defines each of their own methods and accessors on the client prototype, unless the client prototype already has a member with that name.
- Mixin fields, field initializers and constructors never run in the client. That is why the client declares and initializes `DefaultParams` and `MaxAttempts`.
- `@delegate(fn)` sets `fn` as that property on the client prototype; `this` is the instance at call time.

See [Mixins](../05-mixins.md) for the rules and the antipatterns.

## Variations

- **Object literal mixins.** `@use` also takes plain objects: `@use({ isExpired(this: Token) { return this.ExpiresAt < new Date(); } })`.
- **Override one mixed-in method.** Declare the method in the client. The class always wins over its mixins.
- **Two mixins with the same method.** The first one listed in `@use(...)` wins.
- **Extend the ORM's builders.** `SelectQueryBuilder` and the other ORM builders are composed with `@use`; see [Scopes and builder extensions](../../orm/16-scopes-and-builder-extensions.md) for the supported way to add methods to them.

## Pitfalls

- **State in the mixin.** `public Count = 0` in a mixin never runs in the client, so `this.Count++` turns `undefined` into `NaN`. Declare the field in the client.
- **Inherited mixin methods are not copied.** Only the mixin's own members are; a method the mixin class inherits from its superclass is not.
- **Mixins shadow the superclass.** A mixed-in method hides an inherited method of the same name, because only the client's own names are protected.
- **No type checking.** `@use` accepts anything. The merged interface is your promise that the members exist; keep it next to the class and in sync with `@use`.
- **Different field types.** A field declared in the mixin and in the client must have the same type, or TypeScript rejects the merged interface. Write the client's type out (`DefaultParams: Params`) instead of letting it be inferred from the initializer.

## See also

- [Mixins](../05-mixins.md)
- [`typescript-mix`](https://www.npmjs.com/package/typescript-mix): the upstream library `use` and `delegate` come from
- [Scopes and builder extensions](../../orm/16-scopes-and-builder-extensions.md)
