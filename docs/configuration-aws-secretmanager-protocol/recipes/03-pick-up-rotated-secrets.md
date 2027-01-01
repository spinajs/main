# Pick up a rotated secret without a restart

AWS rotates a secret or someone changes a parameter, and the running process still holds the old value. The protocols fetch values only while the configuration loads, and they cache them for 5 minutes. Clear their caches and reload the configuration to read the new values.

## When to use

- Secrets Manager rotation changes a database or API password while the service runs.
- Operations change a Parameter Store setting and want it live without a deployment.
- A long-running worker reloads its configuration on a timer or on a signal.

## What you need

- Packages: `@spinajs/configuration-aws-secretmanager-protocol`, `@spinajs/configuration`, `@spinajs/di`
- AWS references set up as in [Load secrets and settings from AWS into your config](01-load-secrets-and-settings.md).

## Steps

1. Read values where they are used, through `@Config` or `Configuration.get()`. Both read the current tree on every access, so they see the reloaded value.
2. Clear the cache of both AWS protocols. They are DI singletons that outlive a reload, and within `cacheTtl` they return the old value without asking AWS.
3. Call `load()` on the configuration. It fetches every `aws-*` value again.
4. Handle a refused reload: `load()` throws `InvalidConfiguration` when AWS does not deliver a value, and the app goes on with the values it had. After a reload that passed, rebuild objects that copied the old value (a connection pool, an SDK client).

```ts sample
import { AwsParameterStoreVarProtocol, AwsSecretsManagerVarProtocol } from '@spinajs/configuration-aws-secretmanager-protocol';
import { Config, Configuration, ConfigVarProtocol } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

class PartnerApi {
  @Config('partner.apiKey')
  protected ApiKey: string;

  public headers() {
    return { Authorization: `Bearer ${this.ApiKey}` };
  }
}

export async function reloadAwsValues(): Promise<void> {
  const protocols = await DI.resolve(Array.ofType(ConfigVarProtocol));
  for (const protocol of protocols) {
    if (protocol instanceof AwsSecretsManagerVarProtocol || protocol instanceof AwsParameterStoreVarProtocol) {
      protocol.clearCache();
    }
  }

  const config = await DI.resolve(Configuration);
  await config.load();
}

async function main() {
  await DI.resolve(Configuration);
  const api = DI.resolve(PartnerApi);

  // Secrets Manager rotates partner/api-key on a schedule; follow it every 15 minutes.
  const reload = () => {
    reloadAwsValues().catch((err) => console.error('configuration reload failed, the old values stay', err));
  };
  setInterval(reload, 15 * 60 * 1000).unref();
  process.on('SIGHUP', reload);

  console.log(api.headers());
}

void main();
```

With a config file such as:

```js title="config/partner.js"
export default {
  partner: {
    apiKey: 'aws-secrets://partner/api-key',
  },
};
```

## How it works

1. `clearCache()` empties the protocol's `TtlCache`. A fetch already running when you call it still finishes, but its result is not stored.
2. `Configuration.load()` rebuilds the tree from the sources and runs `loadProtocolVars()` again. With empty caches every `aws-*` string goes to AWS.
3. After the first boot, `load()` validates the new tree against the registered schemas. When validation fails, or a value cannot be loaded, it throws `InvalidConfiguration` and keeps the previous tree.
4. `@Config` is a getter that calls `Configuration.get()`, so `PartnerApi.headers()` uses the new key on its next call.

See [Caching](../04-caching.md) and [Configuration service](../../configuration/01-configuration-service.md#reading-and-writing).

## Variations

- **Let the cache expire instead.** Without `clearCache()`, a `load()` reads AWS again only for values older than `cacheTtl`. Set `aws.secretsManager.cacheTtl` or `aws.parameterStore.cacheTtl` (milliseconds) to the staleness you accept.
- **No value caching.** `cacheTtl: 0` makes every `load()` fetch again. Concurrent reads of one secret inside a load are still merged into one AWS call.
- **Clear one protocol.** Call `clearCache()` only on `AwsSecretsManagerVarProtocol` when only secrets rotate, so Parameter Store values stay cached.

## Pitfalls

- **Reads during the reload.** `load()` rebuilds the tree in place. Until it finishes, a `get()` from another request can return `undefined` or the raw `aws-secrets://` string. Reload when that window is acceptable, or keep the value your request already read.
- **One failed fetch refuses the whole reload.** When AWS fails for one reference without a fallback, `load()` throws and every key keeps its old value, also those AWS delivered. Try again later.
- **A fallback replaces a good value.** With `?default=` or `?optional=true`, a fetch that fails during a reload puts the fallback in place of the value the app had.
- **`set()` values are lost.** `load()` rebuilds the tree from the sources; values written with `Configuration.set()` disappear.
- **Copies stay old.** A connection pool or client built from the old password keeps it. Rebuild such objects after the reload.
- **Client options do not reload.** Each protocol builds its SDK client once. A new `region` or `credentials` under `aws.secretsManager` takes effect only after a restart.
- **`DI.uncache(Configuration)` is not enough.** The protocol caches belong to the protocol singletons, not to the configuration. Without `clearCache()` a new configuration reads the same cached values.

## See also

- [Caching](../04-caching.md)
- [Fallbacks and failures](../03-fallbacks-and-failures.md)
- [Configuration service](../../configuration/01-configuration-service.md)
- [Injecting config values](../../configuration/07-injecting-config-values.md)
