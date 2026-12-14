# Keep the domain lists up to date

Choose the lists you trust, download them into the shared store every day with the scheduler, and add your own entries from the CLI. Every running process picks up a change within `lists.refreshSeconds`, without a restart or a deploy.

## When to use

- New disposable-mail domains appear every week and the block list must follow.
- You keep a list of your own (abuse reports, a partner's list) next to the public one.
- One throwaway service runs hundreds of domains on the same mail servers, and blocking their MX hosts is easier than listing each domain.

## What you need

- Packages: `@spinajs/email-verification`, a shared store (see [Choosing a store](../06-choosing-a-store.md)), and `@spinajs/scheduler` for the daily job
- The scheduler set up with its migrations: [Run a recurring job once across replicas](../../scheduler/recipes/01-run-a-recurring-job.md)
- The check enabled: [Refuse throwaway and dead email domains](01-refuse-throwaway-addresses.md)

## Steps

1. List the sources in one config file. A `sources` array you set replaces the default one, so repeat the public list if you still want it. Each `name` becomes the result source `list:<name>`.

```ts sample
const config = {
  emailVerification: {
    lists: {
      refreshSeconds: 30,
      minKeepRatio: 0.5,
      sources: [
        {
          name: 'disposable-email-domains',
          kind: 'block',
          format: 'lines',
          url: 'https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/main/disposable_email_blocklist.conf',
        },
        { name: 'abuse-desk', kind: 'block', format: 'json', url: 'https://lists.acme.com/email/abuse-domains.json' },
        { name: 'throwaway-mx', kind: 'block-mx', format: 'lines', url: 'https://lists.acme.com/email/throwaway-mx.txt' },
      ],
    },
  },
};

export default config;
```

2. Register the daily job: import the scheduler subpath once in a module that runs at boot, in every process that runs the scheduler loop.

```ts sample
import '@spinajs/email-verification/scheduler';
```

   This adds the schedule `email-verification.list-sync`: every 24 hours, on one node of the cluster, skipped while the previous run is still going.

3. Run the first sync yourself after the deploy. The schedule does not start with one.

```sh
npx spinajs email-verification:sync
```

   It prints one line per source, for example `abuse-desk updated 1204`, and exits with code 1 when a source failed.

4. Add your own entries. The CLI writes them under the source `admin`, which no sync ever touches.

```sh
npx spinajs email-verification:block throwaway.example
npx spinajs email-verification:block --mx mx.throwaway.example
npx spinajs email-verification:allow gmail.com outlook.com acme.com
npx spinajs email-verification:list --kind allow
```

## How it works

1. `DomainListSync.run()` takes each source in turn. It sends `If-None-Match` with the ETag of the last download, so an unchanged list costs one `304` (`unchanged`).
2. It parses the body (`lines`: one domain per line, `#` comments skipped; `json`: an array of strings), normalises each entry and drops invalid ones.
3. It refuses an empty list, or one with fewer domains than `minKeepRatio` times the stored count (`refused`). The old list stays.
4. Otherwise `store.replaceSource()` swaps the source's set in one step: readers see the old set or the new one, never a mix.
5. Every list write changes the store's `listVersion`. `ListVerifier` in each process compares it every `refreshSeconds` and reloads when it moved.

`EmailDomainListSyncTask` calls `run()` and fails the run when any source `failed`, naming each one (`list sync failed: abuse-desk: answered 503`), so the scheduler records it and alerts like any failed job. Details: [Domain lists and sync](../04-domain-lists-and-sync.md) and [CLI](../05-cli.md).

## Variations

- **Sync one source now**, for example after you published a new abuse list: `npx spinajs email-verification:sync abuse-desk`.
- **Run the scheduled job now** through the scheduler, so the run is recorded: `npx spinajs scheduler:run email-verification.list-sync --wait`.
- **Without the scheduler**, run `email-verification:sync` from cron, or call the service from your own job:

```ts sample
import { DI } from '@spinajs/di';
import { DomainListSync } from '@spinajs/email-verification';

export async function syncEmailDomainLists(): Promise<string[]> {
  const sync = await DI.resolve(DomainListSync);
  const outcomes = await sync.run();
  return outcomes.filter((o) => o.status === 'failed').map((o) => `${o.source}: ${o.error}`);
}
```

- **A private list behind a token.** A source has no `headers` option and its URL may not carry a user name or password. A token in the query string works: `https://lists.acme.com/email/abuse-domains.json?token=...`.
- **Remove an `admin` entry**: `npx spinajs email-verification:unlist --kind block throwaway.example`.

## Pitfalls

- **A list can block anyone.** A synced `block` list may hold `gmail.com` tomorrow, and the sync applies what the URL returns. Use sources you control or review, and keep `allow` entries for the domains you cannot lose: an `allow` entry beats every block.
- **`block-mx` entries act through the cached DNS verdict.** A domain checked before you added the entry keeps its clean verdict until `dns.ttl.positive` runs out (24 h by default). `block` and `allow` entries apply within `refreshSeconds`.
- **Renaming a source leaves its old entries behind.** Remove them with `email-verification:unlist --kind <kind> --source <old-name> <domains...>`.
- **Arrays do not merge across config files.** Set `lists.sources` in one file only, or the later file's array wins whole.
- **The CLI needs the same config as the app.** Run it with the same `--app` and `--env`, and import the store package from a config module ([why](../05-cli.md#the-store-package-in-the-cli-process)).

## See also

- [Domain lists and sync](../04-domain-lists-and-sync.md)
- [CLI](../05-cli.md)
- [Configuration: lists](../02-configuration.md#lists)
- [Get alerted when a schedule keeps failing](../../scheduler/recipes/07-alert-on-failures.md)
