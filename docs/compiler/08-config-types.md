# Config types

`generateConfigTypes` turns the configuration schemas of a manifest into a TypeScript declaration, so that `@Config('http.port')` and `config.get('http.port')` know the type of each path. The command [`spinajs generate:config-types`](../cli/08-command-reference.md#generateconfig-types) calls it and writes the file.

```ts sample
import { writeFile } from 'node:fs/promises';
import { generateConfigTypes } from '@spinajs/compiler';
import { readManifest } from '@spinajs/manifest';

export async function writeConfigTypes(): Promise<void> {
  const { source, warnings } = await generateConfigTypes(await readManifest('app.manifest.json'), { modules: ['http', 'db'] });
  await writeFile('src/spinajs-config.d.ts', source);
  for (const warning of warnings) process.stderr.write(`${warning}\n`);
}
```

The result:

```ts
declare module '@spinajs/configuration-common' {
  interface ConfigPaths {
    'http.port': number;
  }
}
export {};
```

The options are a `ConfigDeclarationsOptions`, the result `{ source, warnings }` is a `ConfigDeclarationsResult`.

| Option | Default | Meaning |
| --- | --- | --- |
| `moduleName` | `@spinajs/configuration-common` | The module that declares `ConfigPaths` |
| `modules` | all | Configuration modules to include. A name the manifest does not have gives a warning |

## How it works

1. Each entry of `configModules` in the manifest names a JSON Schema, which `registerConfigurationSchema` registered.
2. The module itself and every nested property become one path: `http`, `http.port`, `http.cors.origins`.
3. `$ref` is resolved inside the schema and in the schemas of the manifest. Nothing is read from disk or the network.
4. The paths are sorted by module, and the manifest hash goes into the header, so the file changes only when the manifest does.

## Important behaviour

- A path whose `$ref` cannot be resolved, or that refers to itself, is typed `unknown` and gives a warning.
- Objects are closed: an unknown key is a type error. The objects of a schema the build could read only in part (`x-explicit: 'partial'`) stay open.
- A schema that is not a literal is not in the manifest, so its paths are missing. The build reports it as [CFG010](diagnostics/CFG010.md).

## Related

- [Generating typed config paths](../cli/08-command-reference.md#generateconfig-types): the command and how to use the result
- [`@spinajs/configuration`](../configuration/README.md)
