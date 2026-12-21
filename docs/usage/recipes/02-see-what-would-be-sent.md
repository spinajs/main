# See what your app would send

Before you approve the usage ping, or after you turn it off, check it against your own app. A debug switch prints the exact event to stderr and sends nothing, and the project id can be recomputed by hand.

## When to use

- A security or privacy review asks what data leaves the machine.
- You set an opt-out and want proof that it covers the way you start the app.
- You want to know which project id the maintainers see for your repository.

## What you need

- Packages: `@spinajs/configuration` (it runs the ping), `@spinajs/usage` (only for the pipeline check in [Variations](#variations))
- An app that boots its configuration, for example `node lib/index.js`

## Steps

1. Start the app the way you deploy it, with `SPINAJS_USAGE_DEBUG=1` added.

```sh
SPINAJS_USAGE_DEBUG=1 APP_ENV=prod node lib/index.js
```

2. Read stderr.
   - **Nothing from usage:** a switch turned the ping off. Nothing was sent and nothing was written.
   - **A JSON line:** the ping is on. That line is the full request body, and it was not sent. Until a run without debug has shown the notice on this machine, the one-line notice comes before it.

```text
Spinajs collects anonymous usage data (project hash, @spinajs package versions, Node version). Disable: SPINAJS_USAGE_DISABLED=1. Details: https://github.com/spinajs/main/tree/master/docs/usage
```

The JSON line, formatted:

```json
{
  "api_key": "<public PostHog project key>",
  "event": "spinajs_app_start",
  "distinct_id": "<64 hex characters>",
  "properties": {
    "machineId": "<random UUID from usage.json>",
    "packages": { "@spinajs/configuration": "4.0.3", "@spinajs/di": "4.0.3", "@spinajs/http": "4.0.3" },
    "node": 22,
    "platform": "linux",
    "arch": "x64",
    "env": "production",
    "$geoip_disable": true,
    "$process_person_profile": false
  }
}
```

| Field | Content |
| --- | --- |
| `api_key` | The framework's public, write-only PostHog key. The same for every app |
| `distinct_id` | SHA-256 project id, see step 3 |
| `machineId` | A random UUID made once and stored in `usage.json`. It is not derived from the hardware |
| `packages` | Name and version of every folder in `node_modules/@spinajs`, from the working directory up to the filesystem root. No other scope is read |
| `node` | Major Node version only |
| `platform`, `arch` | `process.platform` and `process.arch` |
| `env` | `development`, `production` or `other`. The environment name itself is not sent |
| `$geoip_disable`, `$process_person_profile` | Tell PostHog to skip the geo lookup and person profiles |

3. Recompute `distinct_id`. With a git `origin` remote, it is the SHA-256 of `spinajs:remote:` plus the remote reduced to `host/org/repo`: lower-case host, no protocol, user, password, `.git` or slashes at the ends. `git@github.com:acme/shop.git` and `https://token@github.com/acme/shop` give the same id.

```ts sample
import { createHash } from 'node:crypto';

const remote = 'github.com/acme/shop';
console.log(createHash('sha256').update(`spinajs:remote:${remote}`).digest('hex'));
```

Without a remote, the key is `spinajs:package:<name>` from the nearest `package.json`. Without a name either, it is the working directory salted with `pathSalt` from `usage.json`, a random value that is never sent.

## How it works

- The debug switch runs after the opt-out checks, so it shows the real result of your switches. A switch that matches wins over `SPINAJS_USAGE_DEBUG`.
- In debug mode the 24-hour limit does not apply, so every start prints the line. `lastSent` is not updated.
- The configuration passes `process.cwd()`, not the app base directory. The git remote and `node_modules` come from where you start the process.
- Without debug, the request is one `POST` of that body to `https://eu.i.posthog.com/i/v0/e/` with a 2 second timeout. Its result is never logged.

See [What is sent](../README.md#what-is-sent) and [Seeing what would be sent](../README.md#seeing-what-would-be-sent).

## Variations

- **Test the opt-out in your pipeline.** `runUsage()` takes the same options the configuration passes, plus overrides for its store, transport and stderr. A recording transport and a temporary store keep the check off the network and off the real `usage.json`. It returns `'skipped'`, `'printed'`, `'sent'` or `'failed'`.

  ```ts sample
  import { mkdtemp, rm } from 'node:fs/promises';
  import { tmpdir } from 'node:os';
  import { join } from 'node:path';
  import { runUsage, UsageStore, type Transport } from '@spinajs/usage';

  // The variables the production image sets. Not process.env: in a pipeline it carries CI, which always disables the ping.
  const imageEnv = { NODE_ENV: 'production', APP_ENV: 'prod', SPINAJS_USAGE_DISABLED: '1' };

  async function main() {
    const dir = await mkdtemp(join(tmpdir(), 'usage-check-'));
    const bodies: string[] = [];
    const transport: Transport = async (_url, body) => {
      bodies.push(body);
      return true;
    };

    try {
      const outcome = await runUsage(
        { cwd: process.cwd(), enabled: true, environment: 'prod', env: imageEnv },
        { store: new UsageStore(dir), transport, stderr: () => undefined, testRunner: false },
      );
      if (outcome !== 'skipped' || bodies.length > 0) {
        throw new Error(`the production image would send usage data (${outcome})`);
      }
      console.log('usage ping is off in the production image');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  void main();
  ```

  Pass `enabled: false` when the app's config sets `system.usage.enabled: false`. The temporary store does not see a machine-wide `"disabled": true`.

- **Block it at the network.** Deny outbound traffic to `eu.i.posthog.com`. The request fails silently, but exit can wait up to about 2 seconds for the timeout, and the notice is still printed. An opt-out switch avoids both.

## Pitfalls

- **A debug run does not count as showing the notice.** It prints the notice while no real run has shown it, and stores only `machineId` and `pathSalt` (created if missing) in `usage.json`. The first run without debug prints the notice again, records it, and sends.
- **A debug run under CI or a test runner prints nothing.** Those environments disable the ping before the debug switch is read. Run the check with the environment of the target machine.
- **The `distinct_id` of a public repository is not secret.** Anyone who knows the remote URL can compute it with the snippet above and match it.

## See also

- [Anonymous usage data](../README.md)
- [Turn off usage data for an app, a machine or a deployment](01-turn-off-usage-data.md)
