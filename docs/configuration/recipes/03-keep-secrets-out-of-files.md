# Keep secrets out of config files

A database password does not belong in a committed file. Write a reference instead, such as `docker-secret://db_password`, and register a protocol that turns it into the real value when the configuration loads. The rest of the app reads `db.Password` as before.

## When to use

- Secrets live in Docker or Kubernetes secret files, a vault or a cloud secret store.
- A value must be computed at boot: a path under a data directory, a value from another service.
- A value is expensive to fetch or depends on a service that starts after the configuration, and should be read only when used.

## What you need

- Packages: `@spinajs/configuration`, `@spinajs/di`
- For AWS: `@spinajs/configuration-aws-secretmanager-protocol` ships `aws-secrets://` and `aws-parameters://`. For files of a file provider: `@spinajs/configuration-fs-protocol` ships `fs-path://`.

## Steps

1. Write the reference in the config file, anywhere a string goes:

```js title="config/db.js"
export default {
  db: {
    Connections: [
      { Name: 'main', Driver: 'orm-driver-mysql', Host: 'db.internal', User: 'shop', Password: 'docker-secret://db_password' },
    ],
  },
};
```

2. Write a class that extends `ConfigVarProtocol`. `Protocol` is the prefix **with** `://`; `getVar(path)` gets the text after it and returns the value.
3. Register it with `@Injectable(ConfigVarProtocol)` and import its module before the configuration resolves.

```ts sample
import { readFile } from 'fs/promises';
import { join } from 'path';
import { DI, Injectable } from '@spinajs/di';
import { Configuration, ConfigVarProtocol } from '@spinajs/configuration';

/** `docker-secret://db_password` -> the contents of /run/secrets/db_password */
@Injectable(ConfigVarProtocol)
export class DockerSecretProtocol extends ConfigVarProtocol {
  public get Protocol() {
    return 'docker-secret://';
  }

  public async getVar(name: string): Promise<string> {
    const dir = process.env.SECRETS_DIR ?? '/run/secrets';
    const content = await readFile(join(dir, name), 'utf-8');
    return content.trim();
  }
}

async function main() {
  const configuration = await DI.resolve(Configuration);
  const connections = configuration.get<Array<{ Name: string; Password: string }>>('db.Connections', []);
  console.log(connections.map((c) => `${c.Name}: password ${c.Password.length} chars`));
}

void main();
```

## How it works

- At the end of `load()`, after every source merged, the configuration walks the whole tree. Each string of the form `<name>://<rest>` with a registered protocol is replaced by `await protocol.getVar(rest, tree)`.
- `http://`, `https://`, `file://` and the other URL schemes are left alone. An unregistered name logs a warning and the string stays.
- All `getVar()` calls run in parallel. A protocol is an `AsyncService`: its `resolve()` runs once before the first call, so open clients there.
- Validation runs after the protocols, so the schema checks the real value, not the reference.

See [Config var protocols](../05-config-var-protocols.md) for the full flow.

## Variations

- **Read the value on first use.** Return a `ConfigVar` instead of the value. Its factory runs when the key is first read; a falsy result is not cached, so a value can appear once its service is up:

  ```ts sample
  import { Injectable } from '@spinajs/di';
  import { ConfigVar, ConfigVarProtocol } from '@spinajs/configuration';

  /** `build-info://commit`: read from the build info file the deploy step writes, when first used. */
  @Injectable(ConfigVarProtocol)
  export class BuildInfoProtocol extends ConfigVarProtocol {
    public static Info: Record<string, string> | null = null;

    public get Protocol() {
      return 'build-info://';
    }

    public getVar(key: string): Promise<ConfigVar> {
      return Promise.resolve(new ConfigVar(() => BuildInfoProtocol.Info?.[key] ?? null));
    }
  }
  ```

  `@Config(path, { defaultValue })` returns the default while such a var reads `null`.

- **Use other config values.** The second argument of `getVar(path, configuration)` is the merged tree as a plain object. Read plain values from it (a vault address); another key's reference may still be unresolved.
- **AWS.** `aws-secrets://prod/db` and `aws-parameters://...` come with caching and fallbacks; see [`@spinajs/configuration-aws-secretmanager-protocol`](../../configuration-aws-secretmanager-protocol/README.md).
- **Whole sections instead of single values.** When a store holds many settings, load them with a [configuration source](04-load-config-from-a-remote-service.md) instead.

## Pitfalls

- **A failed lookup stops the boot.** `load()` throws `InvalidConfiguration` naming the key and the protocol; the log holds the error of the protocol. For a value the app can run without, catch the error in `getVar()` and return a fallback.
- **A protocol nobody registered.** Without the import of its module the reference stays in the config as it is, with a warning. Refuse it in the schema of the section: `Password: { type: 'string', not: { pattern: '^[a-zA-Z0-9-]+://' } }`. Do not put this on a key that may hold a URL.
- **The prefix without `://`.** `Protocol` returning `'docker-secret'` matches nothing.
- **Underscores in the name.** The protocol name allows letters, digits and `-` only: `my_secret://x` is not a reference.
- **References written at runtime.** Protocols run only during `load()`. A reference passed to `set()` or `merge()` stays a string until the next `load()`.
- **Copying a section.** `{ ...section }` or `JSON.stringify(section)` reads every lazy `ConfigVar` in it. A `ConfigVar` anywhere under `system`, or as an array element, is returned as the `ConfigVar` object, not its value.

## See also

- [Config var protocols](../05-config-var-protocols.md)
- [`@spinajs/configuration-fs-protocol`](../../configuration-fs-protocol/README.md)
- [`@spinajs/configuration-aws-secretmanager-protocol`](../../configuration-aws-secretmanager-protocol/README.md)
- [Load config from a database or remote service](04-load-config-from-a-remote-service.md)
