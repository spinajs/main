# Keep a secret in a table

Your application must store a credential it has to read back: a git token, an SMTP password, a key of another service. Encrypt it with `CipherKeyRing` before it reaches the row, keep the id of the key next to it, and you can change the key later without losing a row.

## When to use

- The plain value is needed again, so a hash is not enough. For a password or an API key you only compare, store a hash: see [Issue and verify API keys and signed links](07-issue-and-verify-tokens.md).
- A copy of the database, a backup or a read-only account must not reveal the values.

## What you need

- Packages: `@spinajs/util` (the `@spinajs/util/crypto` subpath, Node only), `@spinajs/orm` with a driver, `@spinajs/configuration`, `@spinajs/di`
- A 32-byte key as 64 hex characters, base64 or base64url: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## Steps

1. Put the key in the configuration, read from a secret store or the environment.

   ```js
   export default {
     app: {
       secrets: {
         encryptionKey: { secret: process.env.SECRETS_KEY_2027 },
       },
     },
   };
   ```

2. Give the table two columns, one for the cipher text and one for the key id. The cipher text is about a third longer than the plain text plus 43 characters; a key id has 16.

   ```ts sample
   import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

   @Migration('default')
   export class CreateProjectSecrets_2027_01_04_09_00_00 extends OrmMigration {
     public async up(connection: OrmDriver): Promise<void> {
       await connection.schema().createTable('project_secrets', (table) => {
         table.increments('Id');
         table.int('ProjectId').notNull();
         table.string('Name', 64).notNull();
         table.text('ValueEnc').notNull();
         table.string('KeyId', 32).notNull();
       });
       await connection.index().unique().name('project_secrets_name_uq').table('project_secrets').columns(['ProjectId', 'Name']);
     }

     public async down(connection: OrmDriver): Promise<void> {
       await connection.schema().dropTable('project_secrets').ifExists();
     }
   }
   ```

3. Encrypt before the insert and decrypt after the read, in one service. The context names the table and the row, so a cipher text copied into another row does not decrypt.

   ```ts sample
   import { Config } from '@spinajs/configuration';
   import { AsyncService, Injectable, Singleton } from '@spinajs/di';
   import { Connection, Hidden, Model, ModelBase, Primary } from '@spinajs/orm';
   import { cipherKeyRingFrom } from '@spinajs/util/crypto';
   import type { CipherKeyOptions, CipherKeyRing } from '@spinajs/util/crypto';

   @Connection('default')
   @Model('project_secrets')
   export class ProjectSecret extends ModelBase<ProjectSecret> {
     @Primary()
     public Id: number;

     public ProjectId: number;

     public Name: string;

     @Hidden()
     public ValueEnc: string;

     @Hidden()
     public KeyId: string;
   }

   @Injectable()
   @Singleton()
   export class ProjectSecrets extends AsyncService {
     @Config('app.secrets.encryptionKey')
     protected EncryptionKey: CipherKeyOptions;

     protected Keys: CipherKeyRing;

     public async resolve(): Promise<void> {
       await super.resolve();
       this.Keys = cipherKeyRingFrom(this.EncryptionKey, 'app.secrets.encryptionKey');
     }

     public async add(projectId: number, name: string, value: string): Promise<void> {
       const { enc, keyId } = this.Keys.encrypt(this.context(projectId, name), value);
       await ProjectSecret.create({ ProjectId: projectId, Name: name, ValueEnc: enc, KeyId: keyId });
     }

     public async read(projectId: number, name: string): Promise<string | null> {
       const row = await ProjectSecret.where('ProjectId', projectId).where('Name', name).first();
       return row ? this.Keys.decrypt(this.context(projectId, name), row.ValueEnc, row.KeyId) : null;
     }

     /** Moves every row to the current key; returns how many it moved. */
     public async reencrypt(): Promise<number> {
       let moved = 0;
       for (;;) {
         const rows = await ProjectSecret.where('KeyId', '<>', this.Keys.currentKeyId).orderBy('Id').take(200);
         if (rows.length === 0) return moved;

         for (const row of rows) {
           const context = this.context(row.ProjectId, row.Name);
           const { enc, keyId } = this.Keys.encrypt(context, this.Keys.decrypt(context, row.ValueEnc, row.KeyId));
           // the old key id in the condition keeps a value that was saved after the read
           await ProjectSecret.update({ ValueEnc: enc, KeyId: keyId }).where('Id', row.Id).where('KeyId', row.KeyId);
           moved++;
         }
       }
     }

     // only the last part may contain "|", so one text names one row
     private context(projectId: number, name: string): string {
       return `project_secrets.ValueEnc|${projectId}|${name}`;
     }
   }
   ```

4. Rotate the key. Make the new key `secret`, move the old one to `previous`, and restart every instance:

   ```js
   encryptionKey: {
     secret: process.env.SECRETS_KEY_2028,
     previous: [process.env.SECRETS_KEY_2027],
   },
   ```

   New values are written under the new key at once, and old rows still decrypt. Then run `reencrypt()` once, from a [CLI command](../../cli/README.md) or a job. When it is done no row needs the old key: remove it from `previous`.

## How it works

- `encrypt(context, plain)` uses AES-256-GCM under the current key with a new random 12-byte IV, and returns `{ enc, keyId }`. `enc` is `v1.<iv>.<tag>.<ct>`, each part base64url.
- The context is authenticated but not stored. `decrypt` needs the same text and throws `InvalidArgument` for another one, as it does for a changed cipher text.
- `decrypt(context, enc, keyId)` takes the key whose id the row stores, from `secret` and `previous`. An unknown id throws `InvalidArgument` that names the configuration path to add the key to.
- `cipherKeyRingFrom` throws `InvalidOption` for a missing or malformed key, so the service above fails when it is resolved, not at the first read. The message names the path, never the value.

See [Crypto helpers](../14-crypto.md#encrypt-a-value) for every function.

## Variations

- **Rolling restart.** An instance on the old configuration cannot read what an instance with the new key writes. Deploy twice: first `secret: OLD, previous: [NEW]` everywhere, then `secret: NEW, previous: [OLD]`.
- **A leaked key.** Rotate as above, and also replace the stored credentials themselves: whoever has the key and a copy of the table can read the old values.

## Pitfalls

- **An auto-increment id in the context.** It is not known before the insert. Use columns that are set before it and never change, or a UUID you generate.
- **Renaming what the context is made of.** A renamed secret no longer decrypts. Decrypt with the old context and encrypt with the new one in the same update.
- **Two rows with one context.** Join the parts with a separator that at most one of them can contain. With two free parts, `a|b` and `c` give the same text as `a` and `b|c`.
- **Running `reencrypt()` during the rollout.** An instance that still writes under the old key can save a value between the read and the update, and the update then overwrites it. Wait until every instance has the new configuration.
- **Searching by the plain value.** The same value gives another cipher text each time, so a `where()` on the encrypted column finds nothing.
- **Dropping the old key too early.** A row whose key is gone cannot be recovered. Check that no row has another `KeyId` first.

## See also

- [Crypto helpers](../14-crypto.md)
- [Issue and verify API keys and signed links](07-issue-and-verify-tokens.md)
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
- [Keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md)
