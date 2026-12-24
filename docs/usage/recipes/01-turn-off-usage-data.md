# Turn off usage data for an app, a machine or a deployment

Every app that resolves `@spinajs/configuration` may send one anonymous `spinajs_app_start` event a day to PostHog. Pick the switch that fits the scope you want to cover: one process, one app's config, every project on a machine, or a whole image.

## When to use

- Your company does not allow outbound telemetry from production.
- The app runs in an air-gapped network or behind an egress allowlist.
- A container image starts without a persistent home directory, so it would print the notice and send on every start.
- You want to stop the ping on your development machine for all projects at once.

## What you need

- Packages: `@spinajs/configuration` (it calls `@spinajs/usage`; apps never call it themselves)
- What is sent and when: [Anonymous usage data](../README.md#what-is-sent)

## Steps

1. **One process or image: set an environment variable.** Either variable works; `DO_NOT_TRACK` is the convention other tools follow too.

```sh
SPINAJS_USAGE_DISABLED=1 node lib/index.js
```

```dockerfile
FROM node:22-alpine
ENV SPINAJS_USAGE_DISABLED=1
WORKDIR /app
COPY . .
CMD ["node", "lib/index.js"]
```

2. **One app, kept in version control: set `system.usage.enabled` in a config file.** It travels with the code, so every machine and every environment of that app is covered.

```js title="config/usage.js"
export default {
  system: { usage: { enabled: false } },
};
```

To turn it off in production only, put the same object in `config/usage.prod.js` instead; see [Use different values per environment](../../configuration/recipes/02-values-per-environment.md).

3. **From code, before the configuration resolves: register a `process.env` value.** The configuration merges it over the real process environment, and the usage switch reads that merged section. Use it when a launcher or a test harness owns the environment.

```ts sample
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';

async function main() {
  DI.register({ SPINAJS_USAGE_DISABLED: '1' }).asValue('process.env');

  const configuration = await DI.resolve(Configuration);
  console.log(configuration.get<string>('process.env.SPINAJS_USAGE_DISABLED'));
}

void main();
```

4. **Every project on one machine: edit `usage.json`.** Add `"disabled": true` to the file, or create it with only that key.

```json
{
  "disabled": true
}
```

The file lives in `%APPDATA%\spinajs\usage.json` on Windows, and in `$XDG_CONFIG_HOME/spinajs/usage.json` or `~/.config/spinajs/usage.json` elsewhere.

## How it works

The configuration calls `reportUsage()` once per process, at the end of its resolve, after validation. `runUsage()` reads `usage.json` and then checks the switches in this order; the first match stops it:

| Check | Turns it off when |
| --- | --- |
| `usage.json` | The file exists but cannot be read or is not a JSON object (fails closed) |
| `system.usage.enabled` | `false` |
| `SPINAJS_USAGE_DISABLED` | Set to anything except `''`, `0` or `false` |
| `DO_NOT_TRACK` | Same rule |
| CI variables | Any of `CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, `BUILDKITE`, `CIRCLECI`, `TRAVIS`, `JENKINS_URL`, `TF_BUILD`, `BITBUCKET_BUILD_NUMBER`, `TEAMCITY_VERSION` is set, same rule |
| Environment | The app environment is `test` (`--env test`, `APP_ENV=test`, or `NODE_ENV=test` with neither of the others set) |
| Test runner | Global `describe` and `it` are both functions (mocha, jest, vitest with `globals: true`) |
| `disabled` in `usage.json` | `true`, `"1"`, any other non-false scalar, or `null`, an object or an array |

When any switch matches, nothing else happens: no notice on stderr, no `git` call, no package scan, no write to `usage.json`, no network request. CI pipelines and test suites need no setup.

See [Turning it off](../README.md#turning-it-off) and [Behaviour](../README.md#behaviour).

## Variations

- **Air-gapped network without a switch.** The request still starts and fails silently, and process exit can wait up to about 2 seconds for its timeout. The first start also prints the notice and writes `usage.json`. Set `SPINAJS_USAGE_DISABLED=1` to skip all of that.
- **In your own configuration class.** A `FrameworkConfiguration` subclass can override the protected `reportUsage()` with an empty method. A `Configuration` that does not extend `FrameworkConfiguration` never sends.
- **Keep it on, but stop the per-start sends of a container.** Mount the config directory (`~/.config/spinajs` or `$XDG_CONFIG_HOME/spinajs`) as a volume. The 24-hour limit and the notice are remembered across restarts.

## Pitfalls

- **`SPINAJS_USAGE_DISABLED=0` or `=false` keeps the ping on.** Those values, and an empty value, count as unset. Use `1`.
- **A string in the config switch stops the app.** `system.usage.enabled: 'no'` fails schema validation with `InvalidConfiguration` at boot. Use the boolean `false`.
- **`"disabled": false` in `usage.json` does not disable.** It is a scalar that reads as false. Use `true`.
- **A switch set after start-up is too late.** The check runs once, when the configuration resolves. Changing `system.usage.enabled` at runtime has no effect on that process.
- **Each worker sends.** The once-per-process guard is per process; cluster workers started at the same moment can each send once. One environment variable on the parent covers them all, because workers inherit it.

## See also

- [Anonymous usage data](../README.md)
- [See what your app would send](02-see-what-would-be-sent.md)
- [Use different values per environment](../../configuration/recipes/02-values-per-environment.md)
- [Environments](../../configuration/02-environments.md)
