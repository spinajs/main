# `@spinajs/fs-onedrive-user`

The OneDrive of the signed-in user as a file provider for `@spinajs/fs`. `fsUserOneDrive` has the file operations of [`fsOneDrive`](../fs-onedrive/README.md). Each one works on the drive of the user the request belongs to, with the Microsoft access that user granted at login.

Use `@spinajs/fs-onedrive` alone when the application has one drive of its own and signs in with a client secret.

## Install

```sh
npm install @spinajs/fs-onedrive-user
```

## Features

| Feature | What it does |
| --- | --- |
| [The user's OneDrive](01-user-drive.md) | `fsUserOneDrive`: when to use it, configuration, scopes, consent, callers without a user, parallel users, copies between drives |

## Quick start

The entry names a provider of `authn.oidc.providers` that has an `access` block with both file scopes.

```ts sample
import '@spinajs/fs-onedrive-user';
import { getFs } from '@spinajs/fs';

export const config = {
  authn: {
    oidc: {
      providers: {
        m365: {
          preset: 'entra',
          tenant: '3f2b6a1c-8d4e-4b7a-9c21-5e6f7a8b9c0d',
          clientId: '00000000-0000-0000-0000-0000000000aa',
          clientSecret: { secret: 'env://OIDC_M365_SECRET' },
          access: { scopes: ['Files.Read', 'Files.ReadWrite'] },
        },
      },
    },
  },
  fs: {
    defaultProvider: 'fs-local',
    providers: [
      { service: 'fsNative', name: 'fs-local', basePath: '/var/app/data' },
      { service: 'fsTemp', name: 'fs-temp', provider: 'fs-local' },
      { service: 'fsUserOneDrive', name: 'my-files', oidcProvider: 'm365' },
    ],
  },
};

/** Called in a request: the report lands in the OneDrive of the user who sent it. */
export async function saveReport(name: string, content: Buffer): Promise<void> {
  await getFs('my-files').write(`Reports/${name}`, content);
}
```

## Related packages

- [`@spinajs/fs-onedrive`](../fs-onedrive/README.md): one drive for the whole application, and the file operations this package inherits.
- [`@spinajs/authn-oidc`](../authn-oidc/16-provider-tokens.md): keeps the users' provider tokens and refreshes them.
- [`@spinajs/authz`](../authz/README.md): `currentPrincipal()`, the user an operation acts for.
- [`@spinajs/msgraph`](../msgraph/README.md): the rest of Microsoft Graph for the signed-in user.
