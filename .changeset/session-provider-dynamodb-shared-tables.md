---
"@spinajs/session-provider-dynamodb": major
---

The store creates its table through the new `@spinajs/dynamodb` package. Several instances may start at the same time on a new table; before, one of them could fail its boot because TTL was turned on twice.

**Breaking: a table the store creates uses on-demand billing.** `readCapacityUnits` and `writeCapacityUnits` are gone and have no effect. An existing table keeps its billing mode. For provisioned capacity, create the table yourself and set the new `authn.session.aws.createTable` to `false`; the store then sends no table command, so a missing table shows at the first session call and not at boot.

**Breaking: `authn.session.aws.configPath` is gone**, and the boot refuses it with `InvalidConfiguration`. Put the content of the file into `config`:

```ts
// Before
aws: { table: 'app_sessions', configPath: './dynamo.json' }
// dynamo.json: { "region": "eu-central-1", "accessKeyId": "...", "secretAccessKey": "..." }

// After
aws: {
  table: 'app_sessions',
  config: {
    region: 'eu-central-1',
    credentials: { accessKeyId: process.env.DYNAMO_KEY_ID, secretAccessKey: process.env.DYNAMO_SECRET },
  },
}
```

On AWS leave `credentials` out: the role of the instance or task signs the requests.

**Breaking: the protected methods `checkSessionTable`, `createSessionTable`, `isTimeToLiveEnabled` and `updateTimeToLive`, and the fields `ConfigPath`, `ReadCapacityUnits` and `WriteCapacityUnits`, are gone.** A subclass that overrides one of these methods still compiles, unless `noImplicitOverride` is on, but the store never calls it. Create such a table with infrastructure code and set `createTable: false`.

A missing `authn.session.aws.table` throws `InvalidOption` instead of a plain `Error`. TTL that is on for an attribute other than `Expiration` is logged as a warning.
